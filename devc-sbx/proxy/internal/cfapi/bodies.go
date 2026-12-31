package cfapi

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// The most of a body a check reads: a JSON body, and an upload (Cloudflare takes a worker of at
// most 64 MiB; its source maps come on top).
const (
	MaxJSON   = 1 << 20
	MaxUpload = 100 << 20
)

// check runs the check of a rule the request matched and its resource has the group of; a rule
// without one passes as it is.
func (d *decider) check(c candidate, r *http.Request) Verdict {
	ok := Verdict{Allow: true}
	if c.name != "" {
		ok.Resource = c.kind + " " + c.name
	}
	var err error
	switch c.rule.Check {
	case "":
		ok.Issues = r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/assets-upload-session") ||
			r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/upload-token")
	case catalog.CheckCloudflareUploadToken:
		ok.Upload, ok.Issues = true, true
	case catalog.CheckCloudflareWorkerDelete:
		err = notForced(r.URL)
	case catalog.CheckCloudflareWorkerUpload:
		err = d.workerUpload(r, c.entry)
	case catalog.CheckCloudflarePagesDeploy:
		err = d.pagesDeploy(r)
	case catalog.CheckCloudflareCreate:
		var name string
		if name, err = d.create(r, c); err == nil {
			ok.Resource = c.kind + " " + name
		}
	case catalog.CheckCloudflareScriptSettings:
		err = jsonBody(r, d.scriptSettings)
	case catalog.CheckCloudflareSecret:
		err = jsonBody(r, func(o map[string]any) error { return secretBody(r.URL.Path, o) })
	case catalog.CheckCloudflarePagesSecret:
		err = jsonBody(r, pagesSecret)
	case catalog.CheckCloudflareConsumer:
		err = jsonBody(r, d.consumer)
	default:
		err = fmt.Errorf("the proxy has no check %q", c.rule.Check)
	}
	if err == nil {
		return ok
	}
	v := refuse("%s %s: %v", r.Method, r.URL.Path, err)
	v.Resource = ok.Resource
	if errors.Is(err, errTooLarge) {
		v.Code = http.StatusRequestEntityTooLarge
	}
	return v
}

var errTooLarge = errors.New("the body is larger than the proxy checks")

// readBody reads at most limit bytes of the request's body.
func readBody(r *http.Request, limit int64) ([]byte, error) {
	if enc := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Encoding"))); enc != "" && enc != "identity" {
		return nil, errors.New("a compressed body is refused")
	}
	if r.ContentLength > limit {
		return nil, errTooLarge
	}
	if r.Body == nil {
		return nil, nil
	}
	b, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	r.Body.Close()
	if err != nil {
		return nil, errors.New("the body could not be read")
	}
	if int64(len(b)) > limit {
		return nil, errTooLarge
	}
	return b, nil
}

// setBody puts the judged body in the request.
func setBody(r *http.Request, b []byte, ctype string) {
	r.Body = io.NopCloser(bytes.NewReader(b))
	r.ContentLength = int64(len(b))
	r.TransferEncoding = nil
	r.Header.Del("Transfer-Encoding")
	r.Header.Del("Content-Length")
	r.Header.Del("Content-Encoding")
	r.Header.Del("Content-Md5")
	r.Header.Set("Content-Type", ctype)
}

// jsonBody judges a JSON object body.
func jsonBody(r *http.Request, judge func(map[string]any) error) error {
	b, err := readBody(r, MaxJSON)
	if err != nil {
		return err
	}
	// JSON sent as something else (a form, say) could be read as something else.
	if ct := r.Header.Get("Content-Type"); ct != "" {
		if mt, _, err := mime.ParseMediaType(ct); err != nil || (mt != "application/json" && mt != "application/merge-patch+json" && mt != "text/plain") {
			return errors.New("the body is not sent as JSON")
		}
	}
	o, err := parseObject(b)
	if err != nil {
		return fmt.Errorf("the body: %w", err)
	}
	if err := judge(o); err != nil {
		return err
	}
	ct := "application/json"
	if strings.HasPrefix(r.Header.Get("Content-Type"), "application/merge-patch+json") {
		ct = "application/merge-patch+json"
	}
	setBody(r, write(o), ct)
	return nil
}

// notForced: force absent or "false". Forcing deletes a worker others still use, and with it the
// data of the Durable Objects they use.
func notForced(u *url.URL) error {
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return errors.New("a query the proxy cannot read")
	}
	for k, vals := range q {
		if !strings.EqualFold(k, "force") {
			continue
		}
		if k != "force" || len(vals) != 1 || vals[0] != "false" {
			return errors.New("a forced delete is refused: it would break other workers that use this one. " +
				"Disconnect them first, or the user deletes it")
		}
	}
	return nil
}

// createKeys: per kind, the key of a create's body that holds the new name, and the others.
var createKeys = map[string][]string{
	catalog.KindKV:     {"title"},
	catalog.KindD1:     {"name", "primary_location_hint", "jurisdiction", "read_replication"},
	catalog.KindR2:     {"name", "locationHint", "storageClass"},
	catalog.KindQueues: {"queue_name", "settings"},
	catalog.KindPages:  {"name", "production_branch", "deployment_configs"},
}

// create: the new name must match a listed key whose entry has the create group.
func (d *decider) create(r *http.Request, c candidate) (string, error) {
	var name string
	err := jsonBody(r, func(o map[string]any) error {
		keys := createKeys[c.kind]
		if err := onlyKeys(o, "the body", keys...); err != nil {
			return err
		}
		var ok bool
		if name, ok = str(o, keys[0]); !ok {
			return fmt.Errorf("the body has no %s", keys[0])
		}
		e := d.cf.Match(c.kind, name)
		if e == nil {
			return errors.New(unlisted(c.kind, name))
		}
		if !e.Has(c.group) {
			return fmt.Errorf("needs %s on services.cloudflare.%s.%q", c.group, c.kind, e.Key)
		}
		if c.kind != catalog.KindPages {
			return nil
		}
		return eachDeploymentConfig(o, func(at string, cfg map[string]any) error {
			return onlyKeys(cfg, at, "compatibility_date", "compatibility_flags")
		})
	})
	return name, err
}

// eachDeploymentConfig judges a Pages project's production and preview settings.
func eachDeploymentConfig(o map[string]any, judge func(at string, cfg map[string]any) error) error {
	cfgs, err := object(o, "deployment_configs", "the body")
	if err != nil {
		return err
	}
	if err := onlyKeys(cfgs, "deployment_configs", "production", "preview"); err != nil {
		return err
	}
	for _, env := range []string{"production", "preview"} {
		cfg, err := object(cfgs, env, "deployment_configs")
		if err != nil {
			return err
		}
		if err := judge("deployment_configs."+env, cfg); err != nil {
			return err
		}
	}
	return nil
}

// secretEntries: every value of a name-to-secret object is null (a removal) or a secret_text.
func secretEntries(m map[string]any, at, value string) error {
	for name, v := range m {
		if v == nil {
			continue
		}
		o, ok := v.(map[string]any)
		if !ok {
			return fmt.Errorf("%s.%s is not a secret", at, clip(name))
		}
		if err := secret(o, at+"."+clip(name), value); err != nil {
			return err
		}
	}
	return nil
}

func secret(o map[string]any, at, value string) error {
	if t, _ := str(o, "type"); t != "secret_text" {
		return fmt.Errorf("%s: only secrets (type secret_text) may be set here", at)
	}
	return onlyKeys(o, at, "name", "type", value)
}

// secretBody judges the three ways wrangler sets a worker's secrets, by the path's last segment:
// /secrets (one secret), /secrets-bulk ({"secrets": {…}}) and /versions/latest ({"env": {…}}).
func secretBody(path string, o map[string]any) error {
	key := ""
	switch path[strings.LastIndex(path, "/")+1:] {
	case "secrets":
		return secret(o, "the body", "text")
	case "secrets-bulk":
		key = "secrets"
	default:
		key = "env"
	}
	if err := onlyKeys(o, "the body", key, "annotations"); err != nil {
		return err
	}
	m, err := object(o, key, "the body")
	if err != nil {
		return err
	}
	return secretEntries(m, key, "text")
}

func pagesSecret(o map[string]any) error {
	if err := onlyKeys(o, "the body", "deployment_configs"); err != nil {
		return err
	}
	return eachDeploymentConfig(o, func(at string, cfg map[string]any) error {
		if err := onlyKeys(cfg, at, "env_vars", "wrangler_config_hash"); err != nil {
			return err
		}
		vars, err := object(cfg, "env_vars", at)
		if err != nil {
			return err
		}
		return secretEntries(vars, at+".env_vars", "value")
	})
}

// consumer: the worker and the dead letter queue it names are listed.
func (d *decider) consumer(o map[string]any) error {
	if err := onlyKeys(o, "the body", "type", "script_name", "environment_name", "settings", "dead_letter_queue"); err != nil {
		return err
	}
	settings, err := object(o, "settings", "the body")
	if err != nil {
		return err
	}
	if err := onlyKeys(settings, "settings", "batch_size", "max_retries", "max_wait_time_ms", "max_concurrency",
		"retry_delay", "visibility_timeout_ms"); err != nil {
		return err
	}
	if err := d.optional(o, "the body", "script_name", catalog.KindWorkers); err != nil {
		return err
	}
	return d.optional(o, "the body", "dead_letter_queue", catalog.KindQueues)
}

// optional: o[k], when it is there, names a listed resource of kind.
func (d *decider) optional(o map[string]any, at, k, kind string) error {
	v, ok := o[k]
	if !ok || v == nil {
		return nil
	}
	s, ok := v.(string)
	if !ok {
		return fmt.Errorf("%s.%s is not a string", at, k)
	}
	if why := d.listed(kind, s); why != "" {
		return errors.New(why)
	}
	return nil
}

func (d *decider) scriptSettings(o map[string]any) error {
	if err := onlyKeys(o, "the body", "logpush", "observability", "tags", "tail_consumers", "streaming_tail_consumers"); err != nil {
		return err
	}
	return d.telemetry(o, "the body")
}

// telemetry judges the keys that send a worker's logs somewhere: tail consumers are listed
// workers; observability names no destination (they are the account's).
func (d *decider) telemetry(o map[string]any, at string) error {
	for _, k := range []string{"tail_consumers", "streaming_tail_consumers"} {
		l, err := objects(o, k, at)
		if err != nil {
			return err
		}
		for i, t := range l {
			here := fmt.Sprintf("%s[%d]", k, i)
			if err := onlyKeys(t, here, "service", "environment"); err != nil {
				return err
			}
			s, _ := str(t, "service")
			if why := d.listed(catalog.KindWorkers, s); why != "" {
				return fmt.Errorf("%s: %s", here, why)
			}
		}
	}
	obs, err := object(o, "observability", at)
	if err != nil {
		return err
	}
	if hasDestination(obs) {
		return errors.New("observability: destinations are refused")
	}
	return nil
}

func hasDestination(o map[string]any) bool {
	for k, v := range o {
		if strings.Contains(strings.ToLower(k), "destination") && nonEmpty(o, k) {
			return true
		}
		if m, ok := v.(map[string]any); ok && hasDestination(m) {
			return true
		}
	}
	return false
}

// workerUpload judges a worker upload (a deploy, a new version): a form whose metadata part names
// only listed resources.
func (d *decider) workerUpload(r *http.Request, e *policy.CloudflareEntry) error {
	boundary, err := formBoundary(r.Header.Get("Content-Type"))
	if err != nil {
		return err
	}
	b, err := readBody(r, MaxUpload)
	if err != nil {
		return err
	}
	parts, err := parseForm(b, boundary)
	if err != nil {
		return err
	}
	if err := d.metadataPart(parts, e); err != nil {
		return err
	}
	out, boundary := writeForm(parts)
	setBody(r, out, "multipart/form-data; boundary="+boundary)
	return nil
}

// metadataPart judges the form's one metadata part and writes it back as judged.
func (d *decider) metadataPart(parts []*part, e *policy.CloudflareEntry) error {
	i := slices.IndexFunc(parts, func(p *part) bool { return p.name == "metadata" })
	if i < 0 {
		return errors.New("the upload has no metadata part")
	}
	p := parts[i]
	if len(p.data) > MaxJSON {
		return errTooLarge
	}
	o, err := parseObject(p.data)
	if err != nil {
		return fmt.Errorf("metadata: %w", err)
	}
	if err := d.metadata(o, e); err != nil {
		return err
	}
	p.data = write(o)
	return nil
}

// metadataKeys are the keys an upload's metadata may have. Those that can name a resource are
// judged below; the others name none.
var metadataKeys = []string{
	"main_module", "body_part", "bindings", "compatibility_date", "compatibility_flags", "usage_model",
	"migrations", "exports", "code_update_strategy", "keep_bindings", "keep_assets", "logpush", "placement",
	"tail_consumers", "streaming_tail_consumers", "limits", "annotations", "assets", "observability",
	"cache_options", "package_dependencies", "tags",
}

// metadata judges an upload's metadata. e is the worker's entry; nil for a Pages function, which
// has no Durable Object classes of its own.
func (d *decider) metadata(o map[string]any, e *policy.CloudflareEntry) error {
	if err := onlyKeys(o, "metadata", metadataKeys...); err != nil {
		return err
	}
	if e == nil && (nonEmpty(o, "migrations") || nonEmpty(o, "exports")) {
		return errors.New("metadata: a Pages function has no migrations")
	}
	bindings, err := objects(o, "bindings", "metadata")
	if err != nil {
		return err
	}
	for i, b := range bindings {
		if err := d.binding(b); err != nil {
			name, _ := str(b, "name")
			return fmt.Errorf("binding %d (%s): %w", i+1, clip(name), err)
		}
	}
	if err := d.telemetry(o, "metadata"); err != nil {
		return err
	}
	m, err := object(o, "migrations", "metadata")
	if err != nil {
		return err
	}
	if m != nil {
		if err := d.migrations(m, e); err != nil {
			return err
		}
	}
	x, err := object(o, "exports", "metadata")
	if err != nil {
		return err
	}
	return d.exports(x, e)
}

// bindingKeys: the binding types that pass, each with its keys besides name and type. A type not
// here is refused: it may reach something no list covers.
var bindingKeys = map[string][]string{
	"plain_text":               {"text"},
	"json":                     {"json"},
	"secret_text":              {"text"},
	"inherit":                  {},
	"assets":                   {},
	"version_metadata":         {},
	"wasm_module":              {"part"},
	"text_blob":                {"part"},
	"data_blob":                {"part"},
	"kv_namespace":             {"namespace_id", "raw"},
	"d1":                       {"id", "database_id", "raw"},
	"r2_bucket":                {"bucket_name", "jurisdiction", "raw"},
	"queue":                    {"queue_name", "delivery_delay", "raw"},
	"service":                  {"service", "environment", "entrypoint", "props"},
	"durable_object_namespace": {"class_name", "script_name", "environment"},
}

// binding: its type is known, it has only that type's keys, and the resource it names is listed.
func (d *decider) binding(b map[string]any) error {
	t, _ := str(b, "type")
	keys, ok := bindingKeys[t]
	if !ok {
		return fmt.Errorf("the binding type %q is not one the proxy can check, so it is refused", clip(t))
	}
	if err := onlyKeys(b, t, append([]string{"name", "type"}, keys...)...); err != nil {
		return err
	}
	why := ""
	switch t {
	case "kv_namespace":
		id, _ := str(b, "namespace_id")
		why = d.listedID(catalog.KindKV, id)
	case "d1":
		// Workers send database_id, Pages id; with both, both are checked.
		n := 0
		for _, k := range []string{"id", "database_id"} {
			if _, there := b[k]; there && why == "" {
				id, _ := str(b, k)
				why = d.listedID(catalog.KindD1, id)
				n++
			}
		}
		if n == 0 {
			why = "it names no database"
		}
	case "r2_bucket":
		s, _ := str(b, "bucket_name")
		why = d.listed(catalog.KindR2, s)
	case "queue":
		s, _ := str(b, "queue_name")
		why = d.listed(catalog.KindQueues, s)
	case "service":
		s, _ := str(b, "service")
		why = d.listed(catalog.KindWorkers, s)
	case "durable_object_namespace":
		return d.optional(b, t, "script_name", catalog.KindWorkers)
	}
	if why != "" {
		return errors.New(why)
	}
	return nil
}

const needsWorkerDelete = "deleting the Durable Object class %q deletes everything stored in it, " +
	"which needs worker.delete too"

// migrations judges Durable Object migrations, in one step or in "steps": a deleted class needs
// worker.delete; a class moved from another worker, that worker listed.
func (d *decider) migrations(m map[string]any, e *policy.CloudflareEntry) error {
	steps, err := objects(m, "steps", "migrations")
	if err != nil {
		return err
	}
	stepKeys := []string{"new_classes", "new_sqlite_classes", "renamed_classes", "deleted_classes", "transferred_classes"}
	if err := onlyKeys(m, "migrations", append([]string{"old_tag", "new_tag", "tag", "steps"}, stepKeys...)...); err != nil {
		return err
	}
	for i, s := range append([]map[string]any{m}, steps...) {
		at := "migrations"
		if i > 0 {
			at = fmt.Sprintf("migrations.steps[%d]", i-1)
			if err := onlyKeys(s, at, append([]string{"tag"}, stepKeys...)...); err != nil {
				return err
			}
		}
		if nonEmpty(s, "deleted_classes") && !e.Has("worker.delete") {
			name := ""
			if l, ok := s["deleted_classes"].([]any); ok {
				name, _ = l[0].(string)
			}
			return fmt.Errorf(needsWorkerDelete, clip(name))
		}
		moved, err := objects(s, "transferred_classes", at)
		if err != nil {
			return err
		}
		for _, t := range moved {
			if err := onlyKeys(t, at+".transferred_classes", "from", "from_script", "to"); err != nil {
				return err
			}
			from, _ := str(t, "from_script")
			if why := d.listed(catalog.KindWorkers, from); why != "" {
				return errors.New(why)
			}
		}
	}
	return nil
}

// exports judges the newer form of the same: each class's "state".
func (d *decider) exports(x map[string]any, e *policy.CloudflareEntry) error {
	for class, v := range x {
		at := "exports." + clip(class)
		o, ok := v.(map[string]any)
		if !ok {
			return fmt.Errorf("%s is not an object", at)
		}
		switch t, _ := str(o, "type"); t {
		case "worker":
			if err := onlyKeys(o, at, "type", "cache"); err != nil {
				return err
			}
			continue
		case "durable-object":
		default:
			return fmt.Errorf("%s: the type %q is not one the proxy can check, so it is refused", at, clip(t))
		}
		if err := onlyKeys(o, at, "type", "state", "storage", "renamed_to", "transferred_to", "transfer_from"); err != nil {
			return err
		}
		state, isStr := str(o, "state")
		if _, there := o["state"]; there && !isStr {
			return fmt.Errorf("%s.state is not a string", at)
		}
		switch state {
		case "", "created", "renamed", "transferred", "expecting-transfer":
		case "deleted":
			if !e.Has("worker.delete") {
				return fmt.Errorf(needsWorkerDelete, clip(class))
			}
		default:
			return fmt.Errorf("%s: the state %q is not one the proxy can check, so it is refused", at, clip(state))
		}
		// Named whatever the state says.
		for _, k := range []string{"transferred_to", "transfer_from"} {
			if err := d.optional(o, at, k, catalog.KindWorkers); err != nil {
				return err
			}
		}
		if state == "transferred" && !nonEmpty(o, "transferred_to") || state == "expecting-transfer" && !nonEmpty(o, "transfer_from") {
			return fmt.Errorf("%s names no worker", at)
		}
	}
	return nil
}

// pagesParts are the parts of a Pages deployment; any other is refused.
var pagesParts = []string{
	"manifest", "branch", "commit_message", "commit_hash", "commit_dirty", "wrangler_config_hash",
	"pages_build_output_dir", "functions-filepath-routing-config.json",
	"_worker.bundle", "_worker.js", "_routes.json", "_headers", "_redirects",
}

// pagesDeploy judges a Pages deployment: its functions are an upload form of their own in the
// _worker.bundle part. (A plain _worker.js brings no bindings.)
func (d *decider) pagesDeploy(r *http.Request) error {
	boundary, err := formBoundary(r.Header.Get("Content-Type"))
	if err != nil {
		return err
	}
	b, err := readBody(r, MaxUpload)
	if err != nil {
		return err
	}
	parts, err := parseForm(b, boundary)
	if err != nil {
		return err
	}
	for _, p := range parts {
		if !slices.Contains(pagesParts, p.name) {
			return fmt.Errorf("the part %q is not one the proxy can check, so it is refused", clip(p.name))
		}
		if p.name != "_worker.bundle" {
			continue
		}
		inner, err := innerBoundary(p.data)
		if err != nil {
			return fmt.Errorf("_worker.bundle: %w", err)
		}
		bundle, err := parseForm(p.data, inner)
		if err != nil {
			return fmt.Errorf("_worker.bundle: %w", err)
		}
		if err := d.metadataPart(bundle, nil); err != nil {
			return fmt.Errorf("_worker.bundle: %w", err)
		}
		p.data, _ = writeForm(bundle)
	}
	out, boundary := writeForm(parts)
	setBody(r, out, "multipart/form-data; boundary="+boundary)
	return nil
}
