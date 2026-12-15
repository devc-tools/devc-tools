package ghapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// An API write never reaches past the git rules: an operation that changes a ref passes only
// when a push making the same change would (policy.Decide's rules), whatever group allowed the
// request.
//
//   - mergePullRequest, enablePullRequestAutoMerge (merges.go's checkMerge): a push to the PR's
//     base branch, with the workflow check.
//   - DELETE git/refs/heads/<branch>: a branch delete; DELETE git/refs/tags/<tag>: a tag delete.
//   - POST releases, PATCH releases/<n>: when the release's tag does not exist yet, creating it
//     (a tags rule), with the workflow check on the tag's target.
//
// Every other ref-changing REST write (contents, git data, merges, update-branch, branch
// renames, …) is refused here even if a group's rules were to match it.

// releaseWrite names a release write that may create a tag: "create" (POST releases), "edit"
// (PATCH releases/<n>), or "".
func releaseWrite(method, rest string) string {
	switch {
	case method == http.MethodPost && rest == "releases":
		return "create"
	case method == http.MethodPatch && releaseIDRe.MatchString(rest):
		return "edit"
	}
	return ""
}

var (
	releaseIDRe = regexp.MustCompile(`^releases/[0-9]+$`)
	pullWriteRe = regexp.MustCompile(`^pulls/[^/]+/(merge|update-branch)$`)
	oidRe       = regexp.MustCompile(`^[0-9a-f]{40}$`)
)

// restRefChange checks a REST write against the ref rules; empty when it passes.
func (d *decider) restRefChange(repo *policy.Repo, r Request, rest string) string {
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return ""
	}
	lower := strings.ToLower(rest)
	switch {
	case r.Method == http.MethodDelete && strings.HasPrefix(lower, "git/refs/heads/") && strings.HasPrefix(rest, "git/refs/heads/"):
		return d.branchDelete(repo, strings.TrimPrefix(rest, "git/refs/heads/"))
	case r.Method == http.MethodDelete && strings.HasPrefix(lower, "git/refs/tags/") && strings.HasPrefix(rest, "git/refs/tags/"):
		return d.tagDelete(repo, strings.TrimPrefix(rest, "git/refs/tags/"))
	case releaseWrite(r.Method, rest) != "":
		return d.releaseTag(repo, releaseWrite(r.Method, rest), strings.TrimPrefix(rest, "releases/"), r.Body)
	}
	first, _, _ := strings.Cut(lower, "/")
	switch {
	case first == "git" || first == "contents" || first == "merges" || first == "merge-upstream" ||
		first == "branches" || pullWriteRe.MatchString(lower):
		return fmt.Sprintf("%s %s changes git data in %s; that is done by push, not the API", r.Method, rest, repo.Label())
	}
	return ""
}

// branchDelete: a rule matching the branch with "delete": true, as a push deleting it needs.
func (d *decider) branchDelete(repo *policy.Repo, b string) string {
	if !validRefName(b) {
		return fmt.Sprintf("%q is not a branch name", b)
	}
	def, err := d.lk.DefaultBranch(d.ctx, repo.Name)
	if err != nil {
		return fmt.Sprintf("could not look up the default branch of %s: %s", repo.Label(), shortError(err))
	}
	rule := policy.MatchBranch(repo.Push, b, def)
	switch {
	case rule == nil && strings.EqualFold(b, def):
		return fmt.Sprintf("deleting %s, the default branch of %s, is refused", b, repo.Label())
	case rule == nil:
		return fmt.Sprintf("deleting branch %s needs a push rule for it with \"delete\": true in %s", b, repo.Label())
	case !rule.Delete:
		return fmt.Sprintf("the rule for %s does not allow delete", b)
	}
	return ""
}

// tagDelete: a tag rule matching the tag with "delete": true.
func (d *decider) tagDelete(repo *policy.Repo, t string) string {
	if !validRefName(t) {
		return fmt.Sprintf("%q is not a tag name", t)
	}
	rule := policy.MatchTag(repo.Tags, t)
	switch {
	case rule == nil:
		return fmt.Sprintf("deleting tag %s needs a tag rule for it with \"delete\": true in %s", t, repo.Label())
	case !rule.Delete:
		return fmt.Sprintf("the rule for tag %s does not allow delete", t)
	}
	return ""
}

// releaseTag checks a release create or edit: when its tag does not exist yet, publishing the
// release creates it, so it needs a matching tags rule and (with "workflows": false) a target
// that brings no workflow files the default branch does not have. A draft is checked the same
// way (publishing it later is a PATCH, checked again).
func (d *decider) releaseTag(repo *policy.Repo, kind, id string, body []byte) string {
	fields, err := releaseFields(body)
	if err != nil {
		return "a release body " + err.Error()
	}
	tag, hasTag := fields["tag_name"]
	target := fields["target_commitish"]
	if kind == "create" && !hasTag {
		return "a release create names no tag_name"
	}
	if !hasTag {
		rel, err := d.lk.Release(d.ctx, repo.Name, id)
		if err != nil {
			return fmt.Sprintf("could not look up release %s of %s: %s", id, repo.Label(), shortError(err))
		}
		tag = rel.Tag
		if _, ok := fields["target_commitish"]; !ok {
			target = rel.Target
		}
	}
	if !validRefName(tag) {
		return fmt.Sprintf("%q is not a tag name", tag)
	}
	exists, err := d.lk.TagExists(d.ctx, repo.Name, tag)
	if err != nil {
		return fmt.Sprintf("could not look up tag %s of %s: %s", tag, repo.Label(), shortError(err))
	}
	if exists {
		return ""
	}
	if policy.MatchTag(repo.Tags, tag) == nil {
		return fmt.Sprintf("the release would create tag %s: no tag rule for %s in %s", tag, tag, repo.Label())
	}
	if repo.Workflows {
		return ""
	}
	if target != "" && !oidRe.MatchString(target) && !validRefName(target) {
		return fmt.Sprintf("target_commitish %q is not a branch or a commit id", target)
	}
	def, err := d.lk.DefaultBranch(d.ctx, repo.Name)
	if err != nil {
		return fmt.Sprintf("could not look up the default branch of %s: %s", repo.Label(), shortError(err))
	}
	paths, err := d.lk.TargetWorkflowPaths(d.ctx, repo.Name, target, def)
	if err != nil {
		return fmt.Sprintf("could not check workflow files for tag %s: %s", tag, shortError(err))
	}
	if len(paths) > 0 {
		return fmt.Sprintf("tag %s would bring %s%s (workflow files are not allowed in %s)", tag, paths[0], more(paths), repo.Label())
	}
	return ""
}

// releaseFields reads a release body's string fields tag_name and target_commitish. The body
// must be one JSON object with no key twice.
func releaseFields(body []byte) (map[string]string, error) {
	if err := noDuplicateKeys(body); err != nil {
		return nil, err
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(body, &m); err != nil || m == nil {
		return nil, errors.New("is not a JSON object")
	}
	out := map[string]string{}
	for _, k := range []string{"tag_name", "target_commitish"} {
		raw, ok := m[k]
		if !ok || string(raw) == "null" {
			continue
		}
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return nil, fmt.Errorf("has a %s that is not a string", k)
		}
		out[k] = s
	}
	return out, nil
}

// checkMerge: merging a pull request (now or by auto-merge) pushes to its base branch; it
// passes only when a push to the base would, the workflow check included. The PR is looked up
// fresh; expected is the mutation's expectedHeadOid, if any.
func (d *decider) checkMerge(repo *policy.Repo, prID, expected string) string {
	pr, err := d.lk.PullRequest(d.ctx, prID)
	if err != nil {
		return "could not look up the pull request: " + shortError(err)
	}
	if !strings.EqualFold(pr.Repo, repo.Name) {
		return fmt.Sprintf("the pull request is in %s, not %s", pr.Repo, repo.Label())
	}
	if expected != "" && expected != pr.HeadOID {
		return fmt.Sprintf("the head of #%d moved; fetch and retry", pr.Number)
	}
	def, err := d.lk.DefaultBranch(d.ctx, repo.Name)
	if err != nil {
		return fmt.Sprintf("could not look up the default branch of %s: %s", repo.Label(), shortError(err))
	}
	rule := policy.MatchBranch(repo.Push, pr.Base, def)
	switch {
	case rule == nil && pr.Base != def && strings.EqualFold(pr.Base, def):
		return fmt.Sprintf("%s differs from the default branch %s of %s only in case", pr.Base, def, repo.Label())
	case rule == nil && pr.Base == def:
		return fmt.Sprintf("merging #%d pushes to %s, the default branch of %s; allowing it needs \"pushDefaultBranch\": {\"branch\": \"%s\"}", pr.Number, pr.Base, repo.Label(), pr.Base)
	case rule == nil:
		return fmt.Sprintf("merging #%d pushes to %s: no push rule for %s in %s", pr.Number, pr.Base, pr.Base, repo.Label())
	}
	if repo.Workflows {
		return ""
	}
	paths, err := d.lk.MergeWorkflowPaths(d.ctx, repo.Name, pr, def)
	if err != nil {
		return fmt.Sprintf("could not check workflow files in #%d: %s", pr.Number, shortError(err))
	}
	if len(paths) > 0 {
		return fmt.Sprintf("merging #%d into %s changes %s%s (workflow files are not allowed in %s)", pr.Number, pr.Base, paths[0], more(paths), repo.Label())
	}
	return ""
}

func more(paths []string) string {
	if len(paths) > 1 {
		return fmt.Sprintf(" and %d more", len(paths)-1)
	}
	return ""
}

// noDuplicateKeys refuses a JSON document with a key twice in one object (at any depth): the
// proxy and GitHub could read different values.
func noDuplicateKeys(b []byte) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var walk func(depth int) error
	walk = func(depth int) error {
		if depth > 64 {
			return errors.New("is nested too deeply")
		}
		tok, err := dec.Token()
		if err != nil {
			return errors.New("is not JSON")
		}
		switch t := tok.(type) {
		case json.Delim:
			switch t {
			case '{':
				seen := map[string]bool{}
				for dec.More() {
					k, err := dec.Token()
					if err != nil {
						return errors.New("is not JSON")
					}
					key, _ := k.(string)
					if seen[key] {
						return fmt.Errorf("has the key %q twice", clip(key))
					}
					seen[key] = true
					if err := walk(depth + 1); err != nil {
						return err
					}
				}
				if _, err := dec.Token(); err != nil {
					return errors.New("is not JSON")
				}
			case '[':
				for dec.More() {
					if err := walk(depth + 1); err != nil {
						return err
					}
				}
				if _, err := dec.Token(); err != nil {
					return errors.New("is not JSON")
				}
			}
		}
		return nil
	}
	if err := walk(0); err != nil {
		return err
	}
	if _, err := dec.Token(); err == nil {
		return errors.New("has trailing data")
	}
	return nil
}

func clip(s string) string {
	if len(s) > 40 {
		return s[:40] + "…"
	}
	return s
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
