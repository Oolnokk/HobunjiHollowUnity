# Your own co-op server

A small program for the computer of whoever hosts. With it you send **one link to all your friends**, nobody sends codes
back, strict networks are far less of a problem, and everybody reconnects by themselves after a hiccup or a reload.

It only passes messages on. Your world still runs in your game window and is saved there, so keep the game open (it may
be in the background) and this program running while you play.

## Once

1. Install [Node.js](https://nodejs.org) (version 18 or newer).
2. Install `cloudflared`, Cloudflare's free tunnel. Friends reach your computer through it; no account and no router changes:
   - Windows: `winget install --id Cloudflare.cloudflared`
   - Mac: `brew install cloudflared`
   - Linux: see Cloudflare's download page
3. Put the files of this folder on your computer.

## Every time

1. Start `start-windows.bat`, or `start-mac-linux.command`. It shows **your server code** and then says *Ready*.
2. In the game: load your world, Settings → **Play online with a friend** → *Invite* → **My own server**. Paste the code
   the first time; the game remembers it. If the browser asks whether the page may reach your device or local network, allow it.
3. Send the link that appears to your friends. They open it in a browser, or paste it under **Join a friend** in the desktop app.

Use Chrome, Edge or Firefox for hosting: Safari does not let a web page talk to a program on the same computer.

## Good to know

- The link changes whenever the program is restarted, because the free tunnel gives a new address each time. For an address that
  stays, use [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) (free account): run `tailscale funnel 8790`, then start
  this with `--public https://your-computer.your-network.ts.net`. Your own domain works the same way.
- Keep the server code to yourself: whoever has it can take over hosting. Only friends should have the link. To make both
  worthless, delete `hobunji-server.json` and start the program again.
- The program listens on this computer only. Everything else comes through the tunnel, and only with the right code or link.
  The tunnel company can technically see the traffic. Friends do not see each other's internet addresses.
- `--port 8800` uses another port; `--no-tunnel` does not start `cloudflared`.
