# Microsoft checker tokens

The code checker needs a WLID token from a signed in Microsoft account. A token lasts about 24 hours and can't be refreshed, so the server signs each checker account in again every 6 hours and saves a fresh one. The bot only reads the tokens. It never signs in.

```
every 6 hours (systemd timer)
  └─ scripts/ms-renew.sh
       └─ for each account, one at a time (up to 330 seconds each)
            Chrome on a virtual screen → sign in → open the redeem page with a made up code
            → catch the WLID1.0= header → save it in data/ms-accounts.enc
bot → reads data/ms-accounts.enc + data/ms-tokens.txt → checks codes
```

## What you need

| Thing | Notes |
|---|---|
| Checker accounts | Microsoft accounts with an authenticator app 2FA set up |
| 2FA secret | The long key shown when you set up the authenticator ("can't scan the code?"), eg `JBSW Y3DP EHPK 3PXP`. Not a 6 digit code |
| Server | Ubuntu amd64. The setup script installs Google Chrome, Xvfb and x11vnc |

More accounts = more lookup speed. Proxies don't help.

## Setup (once)

1. Update and install: `cd /opt/capeify-discord-bot && sudo git pull && sudo bash scripts/setup-ubuntu.sh`
2. Add each account: `sudo bash scripts/ms-accounts.sh add` (name, email, password, 2FA secret. Everything shows while you type, so run `clear` afterwards if someone could see your screen)
3. Get its first token: `sudo bash scripts/ms-accounts.sh renew <name>`
4. Check: `sudo bash scripts/ms-accounts.sh list`, and `/tokens status` in Discord

## Commands (on the server)

| Command | What it does |
|---|---|
| `sudo bash scripts/ms-accounts.sh list` | Name, state, token age |
| `sudo bash scripts/ms-accounts.sh add` | Add an account |
| `sudo bash scripts/ms-accounts.sh update <name>` | Change email, password or 2FA secret |
| `sudo bash scripts/ms-accounts.sh remove <name>` | Delete it and its Chrome profile |
| `sudo bash scripts/ms-accounts.sh renew <name>` | Sign in now, save a fresh token |
| `sudo bash scripts/ms-accounts.sh open <name>` | Open Chrome with its profile to fix it by hand |
| `systemctl list-timers capeify-ms-renew` | When the next run is |
| `sudo journalctl -u capeify-ms-renew -n 50` | Last runs (account name and result only) |

## Fixing an account

When an account says **needs attention**, the renewer skips it and the staff log gets one alert.

| Reason | Fix |
|---|---|
| Extra check (puzzle, "help us protect your account", email or SMS code, approve in app) | Finish it by hand (below) |
| Wrong email or password | `update <name>`, then `renew <name>` |
| Wrong 2FA code | The 2FA secret is wrong. `update <name>` with the right one |
| Too many tries | Nothing. It rests 12 hours and tries again |
| Failed 4 runs in a row | Look at `journalctl`, then `renew <name>` |

Finish an extra check by hand:

1. On the server: `sudo bash scripts/ms-accounts.sh open <name>`
2. On your own PC, new terminal: `ssh -L 5900:localhost:5900 <you>@<server>`
3. Open a VNC viewer (RealVNC Viewer or TigerVNC) and connect to `localhost:5900`
4. In that Chrome: sign in, do the check, say **Yes** to "Stay signed in?"
5. Close the Chrome window. The command ends by itself
6. On the server: `sudo bash scripts/ms-accounts.sh renew <name>` (this also sets it back to ok)

Microsoft remembers the device after this, so it rarely asks again.

## Alerts (staff log)

- An account stops working (once per problem)
- No account has a token from the last 13 hours (the renewal failed several runs in a row)
- A token is refused while checking a code

## Backup: tokens by hand

`/tokens add` in Discord still works. Those tokens are used alongside the account ones and need swapping by hand about once a day.

## Safety

- `data/ms-accounts.enc` is encrypted with a key made from `CODE_SECRET`, mode `600`. Change `CODE_SECRET` and the accounts have to be added again
- Logs only ever show account names and results
- The made up code can never reach a confirm step, and nothing past "Next" is clicked, so nothing is redeemed

## Settings

`config.json` > `codeCheck.microsoft.renew`

| Key | Default | Meaning |
|---|---|---|
| `tokenMaxAgeHours` | 22 | Account tokens older than this aren't used |
| `alertAfterHours` | 13 | Alert when no account has a token newer than this |
| `tooManyTriesWaitHours` | 12 | Rest after "too many tries" |
| `failsBeforeAttention` | 4 | Failed runs in a row before "needs attention" |
