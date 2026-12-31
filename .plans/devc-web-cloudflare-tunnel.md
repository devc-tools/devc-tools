---
status: ready
depends_on: []
---

# devc-web-cloudflare-tunnel — the phone page over a free Cloudflare Tunnel, without Tailscale

Reach `devc web`'s phone page, and other web apps on the same machine, from a phone with no VPN
app and no paid plan. Tailscale's free plan is for non-commercial use only, and paying for it is
ruled out (decided with the user 2026-12-30).

```
phone → https://devc.example.com → Cloudflare Access (emailed code)
                                          ↓ allowed
                    cloudflared on the machine → http://127.0.0.1:48228
```

`devc.example.com` stands for the real name everywhere here: this repo is public, so the real
domain, email address, team name and tokens stay out of it.

## Decisions

- **Cloudflare Tunnel and Access, free plan** (up to 50 users), on a domain already on Cloudflare.
- **Login is Access's One-time PIN**, for one email address. An OIDC provider of the user's own can
  replace it later without touching the tunnel; it is not part of this plan.
- **No devc code changes.** `webHost` already takes any HTTPS host name, and cloudflared keeps the
  public name as the `Host`, which is what `authorize` (`devc/web/server.ts`) expects. If that
  turns out wrong, stop and write the finding here; do not loosen the `Host` or `Origin` checks.
- **One name per app, one level deep** (`notes.example.com`): the free certificate does not cover
  `notes.home.example.com`.
- **Access goes on before the route, and `webHost` changes last.** Until then devc web refuses the
  new name, so a mistake in Access exposes nothing.

## Not to be confused with

- `webLan`: plain HTTP on the home network. Not used here.
- `sandboxHosts`: devc web reaching other machines over ssh. Unrelated.
- [devc-sbx-cloudflare](archived/devc-sbx-cloudflare.md): agents calling Cloudflare's API from a sandbox.
  This plan needs no API token.

## Checklist

### 1. Access (Cloudflare dashboard; the user)

- [ ] Zero Trust is set up on the free plan (it may ask for a card)
- [ ] **Zero Trust > Integrations > Identity providers**: One-time PIN is there, or added
- [ ] **Zero Trust > Access controls > Applications > Create new application > Self-hosted and
      private**: public hostname `devc.example.com`, no path; one Allow policy, Include > Emails >
      the user's address; login method One-time PIN only; session duration 24 hours
- [ ] The mailbox that gets the codes has two-factor login on

### 2. Tunnel (the user)

- [ ] **Networking > Tunnels > Create a tunnel**, then run the install command it shows on the
      machine that runs `devc web`. The command holds the tunnel's token: keep it private. The
      machine needs to reach Cloudflare on port 7844, outbound only; no router change
- [ ] `systemctl is-enabled cloudflared` says `enabled`, and the dashboard shows it connected
- [ ] The tunnel's **Routes > Add route > Published application**: `devc.example.com` to
      `http://127.0.0.1:48228`
- [ ] Access answers first: `curl -sI https://devc.example.com/phone` is a redirect to
      `<team>.cloudflareaccess.com`. Anything else: remove the route and fix step 1

### 3. devc web (the user)

- [ ] Note the current `webHost` in `~/.config/devc/config.jsonc` (or `config.json`), for going back
- [ ] Set `"webHost": "devc.example.com"`, then `systemctl --user restart devc-web`
- [ ] `journalctl --user -u devc-web | grep phone` shows a link with the new name
- [ ] On the phone, open the link and enter the emailed code. If the page asks for the phone link,
      open the link again: the login redirect can drop the token after its `#`
- [ ] Add it to the home screen, and open it from there

### 4. README (an agent, once Validation passes)

- [ ] `devc/README.md`, "The phone page": a section **With Cloudflare Tunnel** beside the
      Tailscale steps, with steps 1 to 3 as they really went, and that the name is public with
      Access as its front door

### 5. Leaving Tailscale (the user, after a few days of use)

- [ ] Nothing else uses it: `tailscale serve status`, and SSH or `sandboxHosts` entries that name
      a `ts.net` host or a `100.…` address
- [ ] Remove it from the phone and the machine

## Validation

With the phone on mobile data, Wi-Fi and Tailscale off:

- [ ] The repo list loads and stays connected (`/ws` works through Access and the tunnel)
- [ ] A terminal opens, takes a typed command and shows its output; a photo attaches
- [ ] After 10 minutes with the phone locked, it reconnects on its own
- [ ] In a private window, `https://devc.example.com/phone` shows Access's login, not devc
- [ ] An address the policy doesn't allow gets no code (the page says one was sent either way)
- [ ] After the machine restarts, the page works again with nobody logged in on it
- [ ] Once the Access session has expired, reloading the page brings the login back. Note here what
      the home screen app shows, since it can't tell this from devc web being down

## Going back

Put the old `webHost` back and restart `devc web`: Tailscale works as before while it is still
installed. Then delete the tunnel's route.

## Another web app on the machine

Its hostname in Access first, then a route on the same tunnel to `http://127.0.0.1:<port>`, then
the `curl` check above. Make the app listen on 127.0.0.1. Unlike devc web, it may have no login of
its own, so Access is then its only lock.

## Risks

- devc web gives a shell on the machine. Its public name is guarded by Access, then by devc's own
  token in the phone link.
- Whoever reads the mailbox passes Access. Hence its two-factor login.
- Cloudflare decrypts the traffic, so it could read what the page shows, tokens included.
- A Cloudflare or tunnel outage cuts off the phone, not the agents, which keep running.
