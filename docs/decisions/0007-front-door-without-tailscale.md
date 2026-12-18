# 0007 A front door without Tailscale

Status: Accepted direction 2026-12-18 (hub-uqrf8). First slice: owner-key
approval and `BEADS_FRONT_DOOR=proxy`.

## Decision

- Tailscale stays the default front door. A hub with no new settings behaves
  exactly as before: deploy checks the tailnet name, `/admin` answers only on
  `serve.sock` and trusts `Tailscale-User-Login`.
- An operator may choose `BEADS_FRONT_DOOR=proxy` in `deploy.env`: their own
  reverse proxy (Caddy is the documented profile) terminates TLS on the same
  ports, 443 and 10000. Keeping the ports keeps the pinned installer and its
  approval-link check unchanged.
- A proxy front door requires `"approval": "owner-key"` in `enroll.json`. The
  owner signs in to `/admin` with a 256-bit key they hold; the hub keeps only
  its SHA-256 digest. Sign-in sets a 12-hour `__Host-` cookie (Secure, HttpOnly,
  SameSite=Strict) signed with a per-process key. Owner-key mode never reads the
  Tailscale header. Deploy refuses a proxy front door with header approval.
- Public ingress stays opt-in. The proxy profile forwards only `/admin*` and
  `/approve/*` on 10000. Core, Dolt and household stay on loopback; 18133's CLI
  and automation routes get no proxy route.

## Where Tailscale is load-bearing (main at 5337ab4)

| Place                                                                | Replacement                                                    | Slice |
| -------------------------------------------------------------------- | -------------------------------------------------------------- | ----- |
| `hub/deploy.sh` 47-60: `tailscale status` must match the host        | `BEADS_FRONT_DOOR=proxy` skips it                              | 1     |
| `hub/enroll.js` 382-406: socket-only, `Tailscale-User-Login` = owner | Owner key and session cookie; TCP allowed in that mode         | 1     |
| `hub/units/*` `--allowed-host ${BEADS_EXPECTED_HOST}`                | None needed: any DNS name works                                | -     |
| Runbook: `tailscale serve` 10000/10443, `tailscale funnel` 443       | Caddy profile with automatic TLS                               | 1     |
| TLS: certificates come from Tailscale                                | Caddy ACME; custom CA option for `bdh`, the installer and `bd` | later |
| `scripts/install.sh` 17, `hub/public.js` 460-462, `docs/client.md`   | Copy that names the operator's front door, not Tailscale       | later |
| `X-Forwarded-For` trust (runbook 264) for per-network enrol limits   | Caddy replaces it for untrusted clients by default; documented | 1     |
| Owner login is a Tailscale identity                                  | Owner key now; passkey (WebAuthn) later                        | later |

## Threat model for public approval

- Anyone on the internet can reach the sign-in form. The key is 256 random bits,
  compared in constant time against its digest; five wrong keys in a minute
  block that address for a minute. There is no global lockout, so a flood cannot
  lock the owner out.
- The session cookie cannot be forged without the per-process key, expires after
  12 hours, and dies on restart. Form posts still need the exact
  `https://<host>:10000` origin, and the CSP forbids framing.
- A proxy copies client headers. That is why owner-key mode ignores
  `Tailscale-User-Login` and why deploy refuses `proxy` with header approval.
  `X-Forwarded-Host` is a routing check, not authentication.
- Approval still shows the 12-character code to match on the requesting device.
- Accepted risk: a leaked key gives an attacker the owner's approval page until
  the owner rotates the digest and restarts automation. A phishable shared
  secret is weaker than a tailnet identity; passkeys close that gap.
- Where 10000 can stay on a LAN or WireGuard, restrict it with `remote_ip`.

## Rejected

- Letting a proxy inject `Tailscale-User-Login`: owner identity becomes whatever
  the proxy says, and one misconfiguration is an auth bypass.
- A one-time code printed on the host console for each approval: it needs SSH
  per approval, which is worse than the key for a phone-only owner.
- New ports: the installer pins `:10000`.

## Revisit if

- Passkey sign-in lands: make it the default for `owner-key` and keep the key as
  recovery.
- A second approver is needed (hub-8of83): keys per approver, not one shared.
