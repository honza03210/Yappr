# Yappr
## Web-Based Peer-to-Peer Proximity Voice Chat

Proximity chat with simple integration into any game.
All that is needed is creating a websocket server in the game (either locally or on the game server) that will feed the position data into the browser client.
At this moment there is a working example of usage in a Minecraft [mod](https://github.com/honza03210/Yappr-minecraft-mod) (client side) and a [plugin](https://github.com/honza03210/Yappr-minecraft-plugin) (server side).
The game generates azn url that passes the important parameters to the browser.

```VOICE_CHAT_URL/#username=PLAYER_USERNAME&room_id=ROOM_NAME&websocket_address=POSITIONS_WEBSOCKET_ADDRESS:%d&user_token=USER_TOKEN&password=ROOM_PASSWORD&autojoin```

Parameters can be put either after ```#``` (recommended) or after ```?```. Everything after ```#``` stays in the browser - it is never sent to the server, proxies or tunnels, so the password and token don't end up in any request log. The old ```?...&password-INSECURE=...``` form still works.

- ```autojoin``` initializes the microphone and joins the room right away. Browsers keep sound off until the user interacts with the page, so the page then asks for one click.
- ```stats``` (optional) collects connection statistics (packet loss, jitter, RTT) and shows a button to download them as JSON.

#### Rooms and passwords
- The first player to join a room sets its password; everyone after has to use the same one. Whoever claims a room name first owns it until the room empties, so game integrations should generate hard-to-guess room IDs (e.g. a random suffix) rather than predictable names.
- Rooms with a password are private and not shown in the room list. Rooms without a password are listed publicly.

Demo version of the voice chat working between players on LAN is [here](https://jaguar-magnetic-deer.ngrok-free.app/).

For a version working fully and reliably on the internet a TURN server is needed as a fallback when direct connection between peers fails (strict firewalls, NATs).

### How To Setup Local Hosting
```
git clone https://github.com/honza03210/Yappr/
cd Yappr
npm install
npm run dev
```

### Tests
```
npm run typecheck   # TypeScript checks of frontend and server
npm test            # server unit + signaling integration tests
npm run test:e2e    # builds, then runs two real Chrome peers with fake microphones
```
The end-to-end tests need Chrome or Chromium (```CHROME_PATH```, default ```/usr/bin/google-chrome```). All of them run in CI on every push and pull request.

### TURN server (free, nothing to host)
Without a TURN server, peers behind strict firewalls or symmetric NATs (some mobile networks, universities, corporate networks) can't connect. Both options below are hosted services with a free tier - copy ```server/.env.example``` to ```server/.env``` and fill in one of them:

- **[Cloudflare Realtime TURN](https://developers.cloudflare.com/realtime/turn/)** (recommended) - 1000 GB/month free. In the Cloudflare dashboard go to *Realtime -> TURN Server*, create a key and put its ID and API token into ```CLOUDFLARE_TURN_KEY_ID``` / ```CLOUDFLARE_TURN_KEY_API_TOKEN```.
- **[Metered Open Relay](https://www.metered.ca/tools/openrelay/)** - 20 GB/month free. Sign up, create an app and put its domain (```yourapp.metered.live```) and API key into ```METERED_DOMAIN``` / ```METERED_API_KEY```.

The server generates short-lived TURN credentials and hands them to clients - the secrets never reach the browser. The startup log says which provider is in use. If nothing is configured (or the provider is unreachable), the STUN-only list in ```./server/src/ice-server-array.ts``` is used, which is enough on LAN and for most home networks.

Only TURN-relayed traffic counts towards the quota; most connections are direct and cost nothing.

### Configuration
Everything is optional and set through environment files (both gitignored):
- ```server/.env``` (template ```server/.env.example```) - ```PORT``` (default 3001), ```ALLOWED_ORIGINS``` and the TURN provider.
- ```frontend/.env``` (template ```frontend/.env.example```) - ```VITE_SIGNALING_URL```, only when the frontend is hosted somewhere else than the signaling server. By default the page connects to the server it was loaded from; in development the Vite dev server (port 5173) proxies signaling to the local server.

### Room size
Audio is sent peer-to-peer: every player sends their voice directly to every other player in the room (full mesh). That needs no media server, but each player's upload and CPU usage grow with the room size, so rooms are capped at 16 people by default (```MAX_ROOM_SIZE``` in ```server/.env```). Beyond roughly 15-20 people a media server (SFU) would be needed, e.g. [Cloudflare Realtime SFU](https://developers.cloudflare.com/realtime/sfu/), which shares the free 1000 GB/month with Cloudflare TURN.

### Websocket position stream formatting
Parsing of the messages is done in ```./frontend/src/position/client-positions.ts```.

The data sent from the game has to be in formatted like this:

```FORMAT;X_POSITION;Y_POSITION;Z_POSITION;PITCH;YAW```

The FORMAT can be used in the future for some advanced game specific processing, right now it can be whatever except SERVER_EVENT and GAME_EVENT - these formats are reserved for special messages that can be used to transfer arbitrary data between the peers - theoretically entire games could be built on top of this layer. **Treat every GAME_EVENT as untrusted input** - it comes from another player's browser and can contain anything that player wants to send. Yappr only limits their size (4 KB) and rate (about 20 per second per peer); validating the content is up to the game. GAME_EVENT is a message that will be forwarded without any changes to all peers. SERVER_EVENT is a message sent by the signalling server and forwarded to the game (more experimental, will be further implemented in the future) - player joined/left a room, etc.
