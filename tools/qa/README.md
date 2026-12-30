# Testy celej appky (Playwright)

Spusti `node tools/fake-provider.js <priečinok s médiami>` (port 9001) a `npm run build && node server/server.js` (port 8080), potom:

* `node tools/qa/phone.js` – mobil na výšku aj na šírku: zoom programu dvoma prstami, panely zdola, prehrávač, potiahnutia, otočenie
* `node tools/qa/tv.js` – Android TV iba ovládačom (1920×1080 a 1280×720): sprievodca, menu, prehrávač, panely, program, nastavenia

* `node tools/qa/xfer.js <port>` – prenos kanálov a kategórií PC → mobil (Android appka simulovaná, relay z Relay.java na <port>) → ďalšie zariadenie
* `node tools/qa/lang.js` – angličtina ako predvolený jazyk, jazyk zvuku a titulkov, posun času programu
* `node tools/qa/short.js` – nízky mobil: celá časť pod obrazom sa posúva
* `node tools/qa/tvnav.js [vzhľad] [1280x720]` – navigácia ovládačom vo vzhľade classic, stage alebo zap, vrátane všetkých stránok nastavení
* `node tools/qa/zap.js` – vzhľad Živý obraz: listovanie nič nespúšťa, OK pustí kanál, doľava/doprava ho zmenší bez prerušenia
* `node tools/qa/shift.js` – pretáčanie živého vysielania; `node tools/qa/vod.js` – filmy a seriály (obe si spúšťajú vlastného poskytovateľa)
* `node tools/qa/tour0.js`, `buf.js` – prvý slide úvodu, veľkosť vyrovnávacej pamäte
* `node tools/qa/features.js [časť názvu]` – menej používané funkcie: zámok, vlastné kategórie, časovač, pripomienky, nahrávanie, dva obrazy, neobvyklé playlisty
* `node tools/qa/xtream.js` – playlist cez prihlásenie Xtream Codes vrátane archívu a odoslania z mobilu
* `node tools/qa/smooth.js` – koľko stojí obraz, keď poskytovateľ ukončí spojenie (spúšťa si vlastných poskytovateľov)

`features.js` a `xtream.js` potrebujú `node tools/fake-xtream.js` (port 9002). `xfer.js` potrebuje aj `dist` na porte 8099.
Android prehrávač: `cd android && ./gradlew testDebugUnitTest` (skutočný ExoPlayer proti falošnému poskytovateľovi).

Každý riadok je `ok` alebo `FAIL`, na konci `ALL OK`.
