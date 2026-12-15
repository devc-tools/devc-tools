package policy

import (
	"errors"
	"fmt"
	"strings"
)

// Ref kinds, as logged.
const (
	KindCreate = "create"
	KindUpdate = "update"
	KindForce  = "force"
	KindDelete = "delete"
)

// Verdicts.
const (
	Allow  = "allow"
	Refuse = "refuse"
)

// ReasonPrefix starts every refusal reason.
const ReasonPrefix = "devc-sbx: "

// ReasonOtherRefused is given to every command of a push that was refused for another command.
const ReasonOtherRefused = ReasonPrefix + "push refused (another ref was refused)"

// ErrMoved is returned by Checker.IsAncestor when old is not GitHub's current value of the ref:
// the ref moved on GitHub since the client last fetched.
var ErrMoved = errors.New("the ref moved on GitHub")

// Command is one receive-pack command.
type Command struct {
	Old, New, Ref string
}

// RefVerdict is the decision on one command.
type RefVerdict struct {
	Ref     string `json:"ref"`
	Kind    string `json:"kind"`
	Verdict string `json:"verdict"`
	Reason  string `json:"reason,omitempty"`

	// Workflows are the guarded paths that refused the command (logged at the top level).
	Workflows []string `json:"-"`
}

// WorkflowPaths are the guarded paths of a repo with "workflows": false: every file below them,
// at any depth. GitHub runs workflows, and the local actions they use, from the pushed commit's
// own copy, with the repo's secrets.
var WorkflowPaths = []string{".github/workflows", ".github/actions"}

// Checker answers the questions a push decision needs from GitHub. All are asked lazily: the
// default branch only when a branch is pushed or workflow files are checked, ancestry and
// workflow diffs only when every cheaper check passed.
type Checker interface {
	DefaultBranch() (string, error)
	// IsAncestor reports whether old is an ancestor of new for the push of ref. It returns
	// ErrMoved when old is not GitHub's current value of ref.
	IsAncestor(ref, old, new string) (bool, error)
	// GuardedDiff lists the files under WorkflowPaths that differ between the default branch
	// def's tip on GitHub and new (vsDefault), and between old and new (vsRemote; nil when old
	// is the zero id). A tag object is compared as the commit it peels to; a target that is
	// not a commit has no files. It returns ErrMoved when ref is a branch and old is not
	// GitHub's current value of it.
	GuardedDiff(ref, old, new, def string) (vsDefault, vsRemote []string, err error)
}

// NewGuardedPaths is the workflow rule: the paths a push brings as new versions are those that
// differ from the default branch's and also from the ref's current version on GitHub (every
// one of them for a ref that does not exist there yet). A branch may keep a change it already
// carries on GitHub, and pick up the default branch's, but nothing new comes in through a push.
func NewGuardedPaths(vsDefault, vsRemote []string, hasRemote bool) []string {
	if !hasRemote {
		return vsDefault
	}
	differs := make(map[string]bool, len(vsRemote))
	for _, p := range vsRemote {
		differs[p] = true
	}
	var out []string
	for _, p := range vsDefault {
		if differs[p] {
			out = append(out, p)
		}
	}
	return out
}

// IsZeroOID reports whether oid is the all-zeros object name git uses for "no object".
func IsZeroOID(oid string) bool {
	return oid != "" && strings.Trim(oid, "0") == ""
}

// Decide applies repo's rules to a push. All or nothing: when any command is refused, every
// command is refused, the others with ReasonOtherRefused.
func Decide(repo *Repo, cmds []Command, c Checker) []RefVerdict {
	out := make([]RefVerdict, len(cmds))
	needs := make([]bool, len(cmds)) // ancestry
	wf := make([]bool, len(cmds))    // workflow files
	refused := false

	var (
		defBranch  string
		defErr     error
		defFetched bool
	)
	defaultBranch := func() (string, error) {
		if !defFetched {
			defBranch, defErr = c.DefaultBranch()
			defFetched = true
		}
		return defBranch, defErr
	}

	for i, cmd := range cmds {
		v := &out[i]
		v.Ref = cmd.Ref
		switch {
		case IsZeroOID(cmd.Old):
			v.Kind = KindCreate
		case IsZeroOID(cmd.New):
			v.Kind = KindDelete
		default:
			v.Kind = KindUpdate
		}
		refuse := func(format string, a ...any) {
			v.Verdict = Refuse
			v.Reason = ReasonPrefix + fmt.Sprintf(format, a...)
			refused = true
		}
		// Every command that brings a commit is checked for workflow files once the cheaper
		// checks pass; a delete brings none.
		wf[i] = !repo.Workflows && v.Kind != KindDelete

		if t, ok := strings.CutPrefix(cmd.Ref, "refs/tags/"); ok && t != "" {
			rule := MatchTag(repo.Tags, t)
			switch {
			case rule == nil:
				refuse("no tag rule for %s in %s", t, repo.Label())
			case v.Kind == KindCreate:
				v.Verdict = Allow
			case v.Kind == KindDelete:
				if rule.Delete {
					v.Verdict = Allow
				} else {
					refuse("the rule for tag %s does not allow delete", t)
				}
			default:
				v.Kind = KindForce
				if rule.Force {
					v.Verdict = Allow
				} else {
					refuse("the rule for tag %s does not allow moving it", t)
				}
			}
			continue
		}

		b, ok := strings.CutPrefix(cmd.Ref, "refs/heads/")
		if !ok || b == "" {
			refuse("ref %s is not a branch or tag", cmd.Ref)
			continue
		}
		def, err := defaultBranch()
		if err != nil {
			refuse("could not look up the default branch of %s: %s", repo.Label(), shortError(err))
			continue
		}
		rule := MatchBranch(repo.Push, b, def)
		switch {
		case rule == nil && b != def && strings.EqualFold(b, def):
			refuse("%s differs from the default branch %s of %s only in case", b, def, repo.Label())
		case rule == nil && b == def:
			refuse("%s is the default branch of %s; allowing it needs \"pushDefaultBranch\": {\"branch\": \"%s\"}", b, repo.Label(), b)
		case rule == nil:
			refuse("no push rule for %s in %s", b, repo.Label())
		case v.Kind == KindCreate:
			v.Verdict = Allow
		case v.Kind == KindDelete:
			if rule.Delete {
				v.Verdict = Allow
			} else {
				refuse("the rule for %s does not allow delete", b)
			}
		case rule.Force:
			// Any update is allowed; no ancestry check is needed.
			v.Verdict = Allow
		default:
			needs[i] = true
		}
	}

	if !refused {
		for i, cmd := range cmds {
			if !needs[i] && !wf[i] {
				continue
			}
			v := &out[i]
			if needs[i] {
				b := strings.TrimPrefix(cmd.Ref, "refs/heads/")
				ff, err := c.IsAncestor(cmd.Ref, cmd.Old, cmd.New)
				switch {
				case errors.Is(err, ErrMoved):
					v.Verdict, v.Reason = Refuse, ReasonPrefix+b+" moved on GitHub; fetch and retry"
					refused = true
				case err != nil:
					v.Verdict, v.Reason = Refuse, ReasonPrefix+"could not check that "+b+" is a fast-forward: "+shortError(err)
					refused = true
				case ff:
					v.Verdict = Allow
				default:
					v.Kind = KindForce
					v.Verdict, v.Reason = Refuse, ReasonPrefix+"not a fast-forward and the rule for "+b+" does not allow force"
					refused = true
				}
				if refused {
					break
				}
			}
			if wf[i] {
				checkWorkflows(repo, cmd, v, c, defaultBranch)
				if v.Verdict == Refuse {
					refused = true
					break
				}
			}
		}
	}

	if refused {
		for i := range out {
			if out[i].Verdict != Refuse {
				out[i].Verdict, out[i].Reason = Refuse, ReasonOtherRefused
			}
		}
	}
	return out
}

// checkWorkflows refuses v when the command brings a new version of a guarded path. Any failure
// of the check refuses too.
func checkWorkflows(repo *Repo, cmd Command, v *RefVerdict, c Checker, defaultBranch func() (string, error)) {
	cantCheck := func(err error) {
		v.Verdict = Refuse
		v.Reason = ReasonPrefix + "could not check workflow files in " + cmd.Ref + ": " + shortError(err)
	}
	def, err := defaultBranch()
	if err != nil {
		cantCheck(fmt.Errorf("could not look up the default branch of %s: %s", repo.Label(), shortError(err)))
		return
	}
	vsDefault, vsRemote, err := c.GuardedDiff(cmd.Ref, cmd.Old, cmd.New, def)
	if errors.Is(err, ErrMoved) {
		b := strings.TrimPrefix(cmd.Ref, "refs/heads/")
		v.Verdict, v.Reason = Refuse, ReasonPrefix+b+" moved on GitHub; fetch and retry"
		return
	}
	if err != nil {
		cantCheck(err)
		return
	}
	paths := NewGuardedPaths(vsDefault, vsRemote, !IsZeroOID(cmd.Old))
	if len(paths) == 0 {
		v.Verdict = Allow
		return
	}
	v.Verdict = Refuse
	v.Workflows = paths
	v.Reason = ReasonPrefix + cmd.Ref + " changes " + paths[0]
	if len(paths) > 1 {
		v.Reason += fmt.Sprintf(" and %d more", len(paths)-1)
	}
	v.Reason += " (workflow files are not allowed in " + repo.Label() + ")"
}

// MatchBranch picks the rule for branch b, given the repo's default branch def.
//
// When b is the default branch, only a rule with "default": true naming it exactly matches. A
// branch that equals the default branch but for case is treated as the default branch too (it
// would collide with it in a clone on a case-insensitive filesystem), so no rule matches it: a
// "default" rule names the default branch exactly. Otherwise "default" rules are skipped, and among the rest: an exact match wins, then the
// pattern with the most literal characters, then the earliest.
func MatchBranch(rules []Rule, b, def string) *Rule {
	if strings.EqualFold(b, def) {
		if b != def {
			return nil
		}
		for i := range rules {
			if rules[i].Default && rules[i].Branch == def {
				return &rules[i]
			}
		}
		return nil
	}
	best, bestScore := -1, -1
	for i := range rules {
		if rules[i].Default {
			continue
		}
		if s := matchScore(rules[i].Branch, b); s > bestScore {
			best, bestScore = i, s
		}
	}
	if best < 0 {
		return nil
	}
	return &rules[best]
}

// MatchTag picks the rule for tag t, matched like branch rules with no default-branch step.
func MatchTag(rules []TagRule, t string) *TagRule {
	best, bestScore := -1, -1
	for i := range rules {
		if s := matchScore(rules[i].Tag, t); s > bestScore {
			best, bestScore = i, s
		}
	}
	if best < 0 {
		return nil
	}
	return &rules[best]
}

// matchScore is -1 when pattern does not match name; otherwise a score where an exact pattern
// beats any glob, and a glob with more literal characters beats one with fewer. Ties keep the
// earlier rule because callers only replace on a strictly greater score.
func matchScore(pattern, name string) int {
	if !strings.Contains(pattern, "*") {
		if pattern == name {
			return 1 << 30
		}
		return -1
	}
	if !Glob(pattern, name) {
		return -1
	}
	return len(pattern) - strings.Count(pattern, "*")
}

// Glob matches name against pattern, where '*' matches any run of characters including '/'
// and everything else is literal.
func Glob(pattern, name string) bool {
	parts := strings.Split(pattern, "*")
	if len(parts) == 1 {
		return pattern == name
	}
	if !strings.HasPrefix(name, parts[0]) {
		return false
	}
	name = name[len(parts[0]):]
	last := parts[len(parts)-1]
	for _, p := range parts[1 : len(parts)-1] {
		i := strings.Index(name, p)
		if i < 0 {
			return false
		}
		name = name[i+len(p):]
	}
	return strings.HasSuffix(name, last)
}

// shortError keeps the first line of an error, bounded.
func shortError(err error) string {
	s := err.Error()
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if len(s) > 200 {
		s = s[:200] + "…"
	}
	return s
}
