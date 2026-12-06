# node-red-contrib-cardata

Node-RED-nodes voor **MINI/BMW CarData**: de toestand van de auto (accustand, bereik,
laadstatus, positie) en het laaddoel naar een virtueel EV-apparaat sturen — bijvoorbeeld
voor Victron VRM/Dynamic ESS — plus ritten bijhouden uit de kilometerstand en positie van
de auto zelf, want CarData houdt zelf geen ritgeschiedenis bij.

*[English version of this page](README.md).*

## Eisen

| | |
| --- | --- |
| Node-RED | 3.0 of nieuwer |
| Node.js | 18 of nieuwer |
| CarData | een client aangemaakt in het [CarData-portaal](https://www.bmw.com/cardata), geabonneerd op "stream" |
| Victron VRM (optioneel) | `@victronenergy/node-red-contrib-victron` **1.7.30 of nieuwer** (het voorbeeld gebruikt `ev_brand`), voor de `victron-virtual`-node (EV-apparaat) waar dit pakket zijn uitvoer voor bedoelt. Staat op npm, en is alleen op het Venus OS-image **Large** standaard aanwezig. |

## Nodes

| Node | Doet |
| --- | --- |
| `cardata-account` | Config-node: client-ID, VIN, inloggen (device-code flow, knop in de editor), container-ID (ook een knop), thuislocatie. VIN en thuislocatie staan in de credentials, zodat ze niet meekomen in een geëxporteerde flow. Deelt één client — en de tokenvernieuwing — met alle nodes hieronder. |
| `cardata-stream` | Verbindt met de CarData MQTT-stream, parseert naar vlakke paden, en stuurt de volledige actuele toestand — klaar om op `victron-virtual` aan te sluiten. Herverbindt automatisch bij tokenvernieuwing. Onthoudt de laatste toestand over een herstart heen, maar stuurt die pas mee met de volgende echte update uit de auto, zodat VRM oude gegevens niet als vers toont. |
| `cardata-target` | Haalt het laaddoel op via de REST-API (niet elke auto streamt dit) — standaard elk uur. |
| `cardata-trips` | Bouwt ritten (afstand, duur, pauzes) uit de toestand die `cardata-stream` stuurt. Optioneel; alleen aansluiten als je ritgeschiedenis wilt. |

## Eerst CarData instellen

Doe dit **voordat** je de nodes installeert, anders hebben ze niets om mee te verbinden:

1. Maak in het MyBMW- of MyMINI-webportaal (niet de app) een CarData-client aan
   ("Create CarData Client"), autoriseer beide scopes `cardata:api:read` en
   `cardata:streaming:read`, en zet **CarData API** en **CarData Stream** aan. Noteer het
   client-ID.
2. Vink de datapunten hieronder aan en bewaar de selectie.

Officiële pagina's: [BMW Group CarData](https://www.bmwgroup.com/en/innovation/connected-car/cardata.html)
en de [MINI CarData FAQ](https://www.mini.co.uk/en-gb/utilities/mini/api/assets/cardata/CarDataFAQ_mini_gb_en.pdf)
(Verenigd Koninkrijk; menunamen verschillen per markt). Een stapsgewijze gids van de community:
[BavarianData portal setup](https://github.com/JustChr/BavarianData/wiki/Getting-Started-1-BMW-Portal-Setup).

## Datapunten aanzetten in het CarData-portaal

Vink bij het instellen van de datastream voor je client deze technical descriptors aan.
Dit zijn de velden die `cardata-stream` herkent (de namen zoals het CarData-portaal ze
toont; BMW vermeldt dat de beschikbaarheid per automodel kan verschillen):

| Veld | Technical descriptor | Gebruikt voor |
| --- | --- | --- |
| `/Soc` | `vehicle.powertrain.electric.battery.stateOfCharge.displayed` | Laadstatus zoals die in de auto wordt getoond. `vehicle.drivetrain.batteryManagement.header` (het cijfer van de hoogspanningsaccu zelf) wordt ook geaccepteerd; staan beide aan, dan wint de laatst ontvangen. |
| `/RangeToGo` | `vehicle.drivetrain.electricEngine.kombiRemainingElectricRange` | Resterende elektrische actieradius in km. |
| `/ChargingState` | `vehicle.drivetrain.electricEngine.charging.status` | `NOCHARGING`, `INITIALIZATION`, `CHARGINGPAUSED` en `CHARGINGENDED` tellen als niet laden, `CHARGINGACTIVE` als laden, `CHARGINGERROR` als fout. |
| `/Ac/Power` | `vehicle.powertrain.electric.battery.charging.power` | Huidig laadvermogen. BMW documenteert het in watt en zegt dat het alleen geldt voor zijn eigen tijdstempel: het wordt niet teruggezet als het laden stopt, dus het pakket zet het op 0 zodra de laadstatus "niet laden" meldt. |
| `/Odometer` | `vehicle.vehicle.travelledDistance` | Kilometerstand; de basis van `cardata-trips`. |
| `/Position/Latitude` | `vehicle.cabin.infotainment.navigation.currentLocation.latitude` | Positie (BMW stuurt die ook als plaatsbepaling in het menu van de auto uit staat); voor `/AtSite` en voor begin, einde en pauzes van ritten. |
| `/Position/Longitude` | `vehicle.cabin.infotainment.navigation.currentLocation.longitude` | Idem. |

Het laaddoel zit niet in de stream: dat komt uit de REST-container, die `cardata-target`
polt. Die container (via de knop "Container aanmaken") vraagt altijd precies deze drie
descriptors, los van wat je voor de stream aanzet:

```
vehicle.powertrain.electric.battery.stateOfCharge.target
vehicle.powertrain.electric.battery.stateOfCharge.displayed
vehicle.powertrain.electric.battery.charging.acLimit.selected
```

BMW begrenst de REST-kant ook op 50 aanroepen/dag per account — het standaard-interval
van `cardata-target` (elk uur) gebruikt er 24 — en staat maar **één streamverbinding per
account** tegelijk toe, ongeacht via welke client/app die loopt (dus `cardata-stream` en
bijvoorbeeld de CarData-app of een andere tool kunnen niet allebei tegelijk de stream
vasthouden).

## Installeren

1. Vanuit de Node-RED-editor: **Menu → Manage palette → Install**, zoek op
   `node-red-contrib-cardata`. Herstart Node-RED daarna; de nodes staan dan onder
   **cardata** in het palet.
2. In Node-RED: **Import → Examples → node-red-contrib-cardata → cardata-victron**: de
   complete flow, met het virtuele EV-apparaat al aangesloten (daarvoor is
   `@victronenergy/node-red-contrib-victron` nodig; zonder Victron gebruik je `cardata-basic`, die eindigt
   in debug-nodes). Open de `cardata-account`-node, vul het client-ID en het VIN in, en
   deploy eenmalig.
3. Klik op **Inloggen** op de account-node: die toont een link en een code. De link gaat naar de BMW- of
   MINI-inlogpagina, afhankelijk van je account. Open hem, vul de code in, bevestig met je MINI/BMW-account. De node pollt automatisch en
   toont "ingelogd" zodra het gelukt is.
4. Klik op **Container aanmaken** (nodig voor het laaddoel) — vult het container-ID zelf
   in, of plak er een die je al eerder met de CarData-API hebt gemaakt.
5. Open de **Electric vehicle**-node (`victron-virtual`) en vul hetzelfde VIN in en de
   accucapaciteit in kWh — CarData heeft daar geen veld voor. Controleer het merk en kies
   je **EV Charger** als je er een op hetzelfde systeem hebt (dat koppelt de auto aan de
   lader, zodat Dynamic ESS weet welke lader welke auto laadt; het enige veld dat het
   voorbeeld niet kan voorinvullen, want het instance verschilt per installatie). Het
   apparaat verschijnt dan in VRM als EV, gevoed door `cardata-stream` (toestand) en
   `cardata-target` (laaddoel).
6. **EV Charger gekozen? Vul dan ook de thuislocatie in** op de account-node. De auto wordt
   alleen aan de lader gekoppeld als hij thuis staat (`/AtSite`), en zonder thuislocatie
   wordt dat nooit gezet: de koppeling komt er dan stilletjes niet. `cardata-stream`
   waarschuwt bij het opstarten als hij ontbreekt.

Het node-ID van het virtuele apparaat staat in het voorbeeld bewust vast: het device-instance
van een Victron virtual device hangt aan dat ID, dus een nieuw ID betekent een tweede
apparaat in VRM.

## MQTT-instellingen: uitgezocht op het echte toestel, niet zomaar aanpassen

| | | |
| --- | --- | --- |
| Keepalive | 25 s | BMW's broker sluit een idle verbinding na ~60 s. Op 60 valt de eerste ping precies op die grens en ligt de verbinding er elke minuut uit. |
| Protocolversie | MQTT v5 | v3.1.1 geeft bij een verbreking geen reden; v5 wel. |
| Sessie | schoon (geen sessie-verlooptijd ingesteld) | Een hoge waarde laat elke afgebroken sessie meetellen en blokkeert nieuwe verbindingen. |

`cardata-stream` herverbindt (en abonneert opnieuw) bij elke echte verbinding, ook na een
tokenvernieuwing — het wachtwoord (het ID-token) van de vorige verbinding werkt vanaf dat
moment niet meer, en de broker controleert dat alleen bij het verbinden zelf.

## Wat de auto wél en niet kan vertellen

De toestand van `cardata-stream` is altijd wat de *auto* meldt: accustand, bereik,
laadstatus, stroom, positie, en (met een ingestelde thuislocatie) of hij daar staat. Hij
weet niets van je thuisbatterij of aansluiting — daarvoor zet je er een energiemanager
naast (Dynamic ESS, of je eigen oplossing).

Het laaddoel (`stateOfCharge.target`) is niet voor elke auto streambaar, vandaar dat
`cardata-target` de REST-API polt (zie [Datapunten](#datapunten-aanzetten-in-het-cardata-portaal)
voor het quotum).

## Ritten

`cardata-trips` heeft geen vast idee van "de auto staat geparkeerd" — CarData heeft geen
contactslot- of geparkeerd-veld. Het weegt hoe lang de auto stilstaat tegen waar hij
staat en of hij laadt: 3 minuten op de ingestelde thuislocatie is genoeg, 90 minuten
tijdens het laden (een snellaadsessie mag een rit niet beëindigen), 45 minuten overal
elders. Een stilstand vanaf 10 minuten komt als pauze in de rit te staan (zo blijft een
tank- of koffiestop, of een laadsessie, zichtbaar in plaats van de rit stilletjes te
verlengen), met eigen duur, plek en of er geladen werd.

Een rit die nog in het geheugen loopt overleeft een herstart van Node-RED niet; de
kilometerstand loopt gewoon door, dus de volgende rit begint bij de juiste afstand, ook al
is die ene onderbroken rit kwijt. Afgeronde ritten komen als één JSON-regel per rit in het
rittenbestand (standaard: `<Node-RED userDir>/cardata/trips-<node-id>.jsonl`, of zet je
eigen pad op de node) — uitlezen met:

```sh
cat <pad> | python3 -m json.tool --json-lines
```

## Privacy

De tokens van de account-node (access/refresh/ID-token, je CarData-account-ID) staan op
twee plekken. Node-RED's eigen credential-opslag bewaart ze versleuteld in
`flows_cred.json` (nooit in een flow-export), maar schrijft dat bestand alleen bij een
deploy. Tokenvernieuwingen gebeuren daartussen, en de refresh-token waarmee je inlogde is
na de eerste vernieuwing vervangen, dus de laatste tokens staan ook in
`<Node-RED userDir>/cardata/<account-id>.tokens.json` (rechten 600, **niet** versleuteld —
dezelfde afweging als de oude `tokens.json`). Bij het starten wint de nieuwste van de twee.
Breedte-/lengtegraad en VIN-achtige veldnamen worden verborgen
in de "unknown fields"-debuguitvoer van `cardata-stream` (`(waarde verborgen)`), zodat een
screenshot van de debug-sidebar je locatie niet lekt.

## Ontwikkelen

```sh
npm test            # unit tests: parsen, ritlogica, OAuth/REST tegen een nep-BMW, nodes laden, vertaalsleutels
```

`CardataClient` accepteert optioneel `authBase`/`apiBase`-URL's; zo wijzen de tests hem naar
de nep-BMW in `test/fake-cardata-auth.js`.

## Bronnen

Technical descriptors zoals ze in het CarData-portaal staan, gecontroleerd tegen
[evcc's CarData-pagina](https://docs.evcc.io/en/vehicles/bmw-cardata). De MQTT-instellingen
hierboven zijn door uitproberen op echte hardware gevonden, en de veldkoppeling is
gecontroleerd aan de stream van een MINI Aceman SE (waaronder dat `stateOfCharge.target`,
niet `targetMin`, het laaddoel is).

## Licentie

MIT — zie [LICENSE](LICENSE).
