# node-red-contrib-cardata

Node-RED nodes for **MINI/BMW CarData**: stream the car's state (charge level, range,
charging status, position) and its charge target into a virtual EV device — e.g. for
Victron VRM/Dynamic ESS — plus trip tracking built from the car's own odometer and
position, since CarData itself keeps no trip history.

*[Nederlandse versie van deze pagina](README.nl.md).*

## Requirements

| | |
| --- | --- |
| Node-RED | 3.0 or newer |
| Node.js | 18 or newer |
| CarData | a client created in the [CarData portal](https://www.bmw.com/cardata), subscribed to "stream" |
| Victron VRM (optional) | `@victronenergy/node-red-contrib-victron` **1.7.30 or newer** (the example uses `ev_brand`), for the `victron-virtual` (EV device) node this package's output is meant to feed. It's on npm, and preinstalled only on the Venus OS **Large** image. |

## Nodes

| Node | What it does |
| --- | --- |
| `cardata-account` | Config node: client ID, VIN, login (device-code flow, button in the editor), container ID (also a button), home location. VIN and home location are stored as credentials, so they don't end up in exported flows. Shares one client — and its token refresh — with every node below. |
| `cardata-stream` | Connects to the CarData MQTT stream, parses it into flat paths, and sends the full current state — ready to wire into `victron-virtual`. Reconnects automatically on token refresh. Keeps the last state across a Node-RED restart, but only sends it along with the next live update from the car, so VRM doesn't show old data as fresh. |
| `cardata-target` | Polls the charge target through the REST API (not every vehicle streams it) — hourly by default. |
| `cardata-trips` | Builds trips (distance, duration, pauses) from `cardata-stream`'s state output. Optional; wire it in only if you want trip history. |

## Set up CarData first

Do this **before** installing the nodes, otherwise there is nothing for them to connect to:

1. In the MyBMW / MyMINI web portal (not the app), create a CarData client
   ("Create CarData Client"), authorize both scopes `cardata:api:read` and
   `cardata:streaming:read`, and switch on **CarData API** and **CarData Stream**. Note the
   client ID.
2. Tick the data points below and save the selection.

Official pages: [BMW Group CarData](https://www.bmwgroup.com/en/innovation/connected-car/cardata.html)
and [MINI CarData FAQ](https://www.mini.co.uk/en-gb/utilities/mini/api/assets/cardata/CarDataFAQ_mini_gb_en.pdf)
(UK; menu names differ per market). A step-by-step guide by the community:
[BavarianData portal setup](https://github.com/JustChr/BavarianData/wiki/Getting-Started-1-BMW-Portal-Setup).

## Data points to enable in the CarData portal

When you configure the datastream for your client, tick these technical descriptors.
They are the ones `cardata-stream` recognizes (names as listed in the CarData portal; BMW
notes that availability can vary by vehicle model):

| Field | Technical descriptor | Used for |
| --- | --- | --- |
| `/Soc` | `vehicle.powertrain.electric.battery.stateOfCharge.displayed` | State of charge as shown in the car. `vehicle.drivetrain.batteryManagement.header` (the high-voltage battery's own figure) is accepted too; if both are on, the latest one received wins. |
| `/RangeToGo` | `vehicle.drivetrain.electricEngine.kombiRemainingElectricRange` | Remaining electric range in km. |
| `/ChargingState` | `vehicle.drivetrain.electricEngine.charging.status` | `NOCHARGING`, `INITIALIZATION`, `CHARGINGPAUSED` and `CHARGINGENDED` count as not charging, `CHARGINGACTIVE` as charging, `CHARGINGERROR` as an error. |
| `/Ac/Power` | `vehicle.powertrain.electric.battery.charging.power` | Current charging power. BMW documents it in watt and says it is only valid for its own timestamp: it is not reset when charging stops, so the package sets it to 0 as soon as the charging status says "not charging". |
| `/Odometer` | `vehicle.vehicle.travelledDistance` | Odometer in km; the basis of `cardata-trips`. |
| `/Position/Latitude` | `vehicle.cabin.infotainment.navigation.currentLocation.latitude` | Position (BMW sends it whether or not GPS positioning is switched on in the car's menu); used for `/AtSite` and for trip start/end/pauses. |
| `/Position/Longitude` | `vehicle.cabin.infotainment.navigation.currentLocation.longitude` | Same. |

The charge target is not part of the stream: it comes from the REST container, which
`cardata-target` polls. That container (made by the "Create container" button) always asks
for exactly these three descriptors, regardless of what you enable for the stream:

```
vehicle.powertrain.electric.battery.stateOfCharge.target
vehicle.powertrain.electric.battery.stateOfCharge.displayed
vehicle.powertrain.electric.battery.charging.acLimit.selected
```

BMW also rate-limits the REST side to 50 calls/day per account — `cardata-target`'s
hourly default uses 24 of those — and allows only **one streaming connection per
account** at a time, regardless of which client/app opens it (so `cardata-stream` and,
say, the CarData app or another tool can't both hold the stream at once).

## Install

1. From the Node-RED editor: **Menu → Manage palette → Install**, search for
   `node-red-contrib-cardata`. Restart Node-RED afterwards; the nodes appear under
   **cardata** in the palette.
2. In Node-RED: **Import → Examples → node-red-contrib-cardata → cardata-victron**: the
   complete flow, with the virtual EV device already wired up (it needs
   `@victronenergy/node-red-contrib-victron`; without Victron use `cardata-basic`, which ends in debug
   nodes). Open the `cardata-account` node, fill in the client ID and VIN, and deploy
   once.
3. Click **Log in** on the account node: it shows a link and a code. The link goes to the BMW or MINI
   login page, whichever belongs to your account. Open it, enter the code, confirm with your MINI/BMW account. The node polls automatically and
   shows "logged in" once done.
4. Click **Create container** (needed for the charge target) — fills in the container ID
   itself, or paste one you already created with the CarData API.
5. Open the **Electric vehicle** node (`victron-virtual`) and fill in the same VIN and the
   battery capacity in kWh — CarData has no capacity field. Check the brand, and pick your
   **EV Charger** if you have one on the same system (that links the car to the charger,
   so Dynamic ESS knows which charger charges which car; it's the one setting the example
   can't pre-fill, because the instance differs per installation). The device then shows
   up in VRM as an EV, fed by `cardata-stream` (state) and `cardata-target` (charge target).
6. **Picked an EV Charger? Then fill in the home location** on the account node. The car is
   only linked to the charger while it's at home (`/AtSite`), and without a home location
   that is never set: the link silently never happens. `cardata-stream` warns at startup
   when it's missing.

The virtual device's node ID is kept stable in the example: a Victron virtual device's
instance is tied to that ID, so a new ID means a second device in VRM.

## MQTT settings: tuned on the actual hardware, don't change lightly

| | | |
| --- | --- | --- |
| Keepalive | 25 s | BMW's broker closes an idle connection after ~60 s. At 60 the first ping lands exactly on that edge and the connection drops every minute. |
| Protocol version | MQTT v5 | v3.1.1 gives no reason on disconnect; v5 does. |
| Session | clean (no session expiry set) | A high session-expiry value keeps every dropped session counting and blocks new connections. |

`cardata-stream` reconnects (and resubscribes) on every real connect, including after a
token refresh — the previous connection's password (the ID token) stops working the
moment a new one is issued, and the broker only checks credentials at connect time.

## What the car can tell you, and what it can't

`cardata-stream`'s state only ever reflects what the *car* reports: charge level, range,
charging status, current, position, and (if a home location is set) whether it's at that
site. It knows nothing about your home battery or grid connection — pair it with an
energy manager (Dynamic ESS, or your own) for that.

The charge target (`stateOfCharge.target`) isn't streamable for every vehicle, which is
why `cardata-target` polls the REST API instead (see [Data points](#data-points-to-enable-in-the-cardata-portal)
for its rate limit).

## Trips

`cardata-trips` has no fixed idea of "the car is parked" — CarData doesn't expose an
ignition or parked signal. It weighs how long the car has been stationary against where
it is and whether it's charging: 3 minutes at the configured home location is enough,
90 minutes while charging (a fast-charging stop shouldn't end a trip), 45 minutes
anywhere else. A stop of 10 minutes or more gets recorded as a pause inside the trip
(so a fuel/coffee stop or a charging session shows up, rather than silently extending
the trip), with its own duration, location and whether the car was charging.

A trip still open in memory does not survive a Node-RED restart; the odometer keeps
counting from where it left off, so the next trip starts from the right distance even
though the interrupted one is lost. Completed trips are appended as one JSON line per
trip to the trips file (default: `<Node-RED userDir>/cardata/trips-<node-id>.jsonl`,
or set your own path on the node) — read them back with:

```sh
cat <path> | python3 -m json.tool --json-lines
```

## Privacy

The account node's tokens (access/refresh/ID token, your CarData account ID) live in two
places. Node-RED's own credential store keeps them encrypted in `flows_cred.json` (never in
a flow export), but Node-RED only writes that file on a deploy. Token refreshes happen
in between, and the refresh token you logged in with is replaced after the first one, so
the latest tokens are also kept in `<Node-RED userDir>/cardata/<account-id>.tokens.json`
(permissions 600, **not** encrypted — the same trade-off the old `tokens.json` made). On
startup the newest of the two wins. Latitude/longitude and VIN-like field names are masked in
`cardata-stream`'s "unknown fields" debug output (`(value hidden)`), so a debug sidebar
screenshot doesn't leak your location.

## Development

```sh
npm test            # unit tests: parsing, trip logic, OAuth/REST against a fake BMW, node loading, locale keys
```

`CardataClient` takes optional `authBase`/`apiBase` URLs, which is how the tests point it at
the fake BMW in `test/fake-cardata-auth.js`.

## Sources

Technical descriptors as listed in the CarData portal, cross-checked against
[evcc's CarData page](https://docs.evcc.io/en/vehicles/bmw-cardata). The MQTT settings
above were found by trial on real hardware, and the field mapping was checked against the
stream of a MINI Aceman SE (including that `stateOfCharge.target`, not `targetMin`, is the
charge target).

## License

MIT — see [LICENSE](LICENSE).
