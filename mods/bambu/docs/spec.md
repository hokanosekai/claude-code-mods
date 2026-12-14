# Spec : mod `bambu`

Mod Claude Code qui pilote une imprimante Bambu Lab en LAN, de A à Z : choix des presets, slicing headless, impression, suivi. Claude fait le travail, l'utilisateur garde la main sur tout ce qui bouge l'imprimante.

Statut : design validé le 2026-12-13, revu le même jour (corrections intégrées). Plans A et B livrés (lecture, presets, 3MF, découpe). Plan C (actions gardées et suivi) implémenté, format des commandes confirmé sur une P1S le 2026-12-14, acceptation manuelle (C15) en attente. Cible de test : une P1S + AMS.

## 1. Périmètre

### Dans la v1

- Statut en direct : état, progression, temps restant, couche, fichier, températures (buse, plateau, chambre), erreurs HMS.
- AMS : slots (type, couleur, reste estimé, slot actif), humidité et température, bobine externe (`vt_tray`).
- Presets Bambu Studio : liste filtrée par modèle et buse, détail avec valeurs effectives (héritage `inherits` résolu).
- Inspection 3MF : plates, objets, filaments requis, correspondance avec l'AMS.
- Slicing headless via le CLI de Bambu Studio, avec overrides sur liste blanche.
- Actions gardées : impression, pause, reprise, arrêt, températures, réglage d'un slot AMS.
- Suivi : Claude est réveillé sur les événements clés d'une impression.

### Hors v1

- Imprimantes non Bambu (le state normalisé laisse la porte ouverte à un autre driver).
- Plusieurs imprimantes dans l'UI (le state est déjà indexé par un id local, voir §4).
- Caméra, cloud Bambu, génération de modèles CAD.
- Écriture dans le dossier de config de Bambu Studio.
- Overrides hors liste blanche, températures hors bornes.

### Modèles visés

Bambu en mode LAN : P1S, P1P, X1/X1C, A1, A1 mini. Même protocole MQTT et même FTPS. Les différences (pas de chambre chauffée sur A1, AMS lite) passent par un champ `model` et des champs `null` quand absents.

### Prérequis côté imprimante

- Mode **LAN only** activé, code d'accès LAN relevé.
- Le **mode développeur** est requis pour les commandes LAN : vérifié sur une P1S en firmware 01.10.00.00 (2026-12-14), où le firmware refuse une commande avec le mode coupé (code `0x05024007`, voir §7). Non vérifié sur X1, P1P et A1. Sans lui, la lecture marche mais les commandes sont refusées : le mod affiche alors « commandes refusées : active le mode développeur (LAN) sur l'imprimante » au lieu d'échouer en silence.

## 2. Décisions

| Sujet | Décision | Pourquoi |
|---|---|---|
| MCP tiers (`mcp-3D-printer-server`) | non, tout dans le mod | une seule install, une seule connexion MQTT, garde-fous non contournables, pas de surface `MCP_ALLOW_EXECUTABLE_ARG` |
| Langage du helper | Go | binaire statique ~10 Mo, cross-compile trivial, contrôle fin du TLS |
| Distribution du helper | GitHub Releases, téléchargé par `curl` via `$.process.run`, sha256 épinglés dans le source du mod, `helperPath` en secours | `$.http.fetch` ne rend que du texte et `$.fs.write` plafonne à 4 Mio (§5) |
| `state.json` sur disque | supprimé, état dans `$.state` | plus de MCP à découpler, aucun secret possible sur disque |
| Nombre d'imprimantes | une en UI, schéma `printers[id]` avec id local | coût nul maintenant, pas de casse plus tard, serial hors du state |
| Confirmations | toute écriture, quelle que soit la source (§7) | décision du 2026-12-14 : l'écart à la version initiale (selon source et réversibilité) est assumé, un bouton ou une commande ne sont pas assez sûrs pour s'en passer |
| Impression par Claude | seulement un `sliceId` produit par le helper, hash lié au récap | Claude a Write/Bash : un chemin libre casserait le lien entre confirmé et envoyé |
| Suivi | `$.prompt.submit`, codes et énumérations seulement | `$.session.append` ne réveille pas une session inactive |
| Slicing | headless via CLI Bambu Studio, asynchrone (`jobId`) | objectif A-Z ; un appel d'outil bloquant 10 min n'est pas tenable |

## 3. Architecture

```
[Bambu] ──MQTT TLS 8883──┐
        ──FTPS 990───────┤
                         ▼
              bambu-helper (Go, enfant du mod)
                  stdin  ◄── requêtes JSON-lines {id, method, params}
                  stdout ──► réponses {id, result|error} + événements {event, ...}
                  exec   ──► bambustudio --slice ... (slicerPath, env minimal)
                         ▲
                         │ $.process.open
              mod bambu (TS)
               ├─ bootstrap : curl + sha256 + chmod via $.process.run, ou userConfig.helperPath
               ├─ $.state : printers[id]
               ├─ panneau, status line
               ├─ /bambu ...
               ├─ outils pour Claude ($.tool.register) + confirmations ($.ui.ask)
               └─ suivi : $.prompt.submit sur événements
```

Le module du mod n'a ni Node ni réseau direct vers l'imprimante : tout ce qui touche l'imprimante, les fichiers 3MF, les modèles et le slicer passe par le helper.

### Arborescence

```
mods/bambu/
├── .claude-plugin/plugin.json
├── hooks/
│   ├── hooks.json
│   ├── register.tsx      (wiring : session.start, commandes, outils, rendu)
│   ├── bootstrap.ts      (téléchargement, hash, chmod, choix du binaire)
│   ├── pinned.ts         (version et sha256 épinglés, générés par scripts/pin-bambu-helper.sh)
│   ├── helper.ts         (spawn, protocole, relance)
│   ├── state.ts          (atomes, fraîcheur, connexion, status line)
│   ├── panel.tsx         (panneau)
│   ├── command.ts        (/bambu)
│   ├── tools.ts          (outils Claude)
│   ├── confirm.ts        (récap + $.ui.ask, vérifications avant envoi)
│   ├── match.ts          (filaments requis ↔ slots AMS → ams_mapping)
│   ├── sanitize.ts       (chaînes non fiables, §7)
│   └── watch.ts          (événements de suivi → $.prompt.submit)
├── types/index.d.ts
├── tests/
├── docs/
│   ├── spec.md
│   └── samples/          (rapports MQTT réels, secrets masqués)
└── helper/               (module Go)
    ├── cmd/bambu-helper/
    ├── internal/{rpc,tlsbambu,bridge,state,ftps,threemf,mesh,presets,slicer,jobs,commands,redact}
    └── Makefile          (build croisé reproductible, checksums.txt)
```

Hors du module : `.github/workflows/bambu-helper.yml` (tests, release sur tag, vérif de l'épinglage) et `scripts/pin-bambu-helper.sh` (écrit `hooks/pinned.ts` depuis `checksums.txt`).

### Helper Go, un package par responsabilité

| Package | Rôle |
|---|---|
| `rpc` | JSON-lines sur stdin/stdout, `hello {version, protocol}`, timeouts |
| `tlsbambu` | config TLS partagée MQTT/FTPS : vérification de chaîne contre la CA Bambu embarquée et du CN faite à la main (§7) |
| `bridge` | connexion, `pushall`, deep merge des rapports partiels (tableaux `ams.ams[]`, `tray[]` fusionnés par `id`), backoff, `sequence_id` |
| `state` | rapport brut → état normalisé |
| `ftps` | client FTPS implicite 990 avec réutilisation de la session TLS sur le canal de données (client maison ou fork, `jlaffaye/ftp` ne le gère pas bien), progression |
| `threemf` | plates, objets, filaments requis (`slice_info.config`, `project_settings.config`), extraction bornée |
| `mesh` | bbox, volume, nombre de triangles pour STL/OBJ ; STEP délégué au slicer |
| `presets` | scan des dossiers, résolution `inherits` jusqu'à `system/`, aplatissement, filtre modèle/buse |
| `slicer` | construction de l'argv, exécution avec env minimal, `--pipe` pour la progression, lecture du résultat |
| `jobs` | dossiers de job, registre `{sliceId → chemin, sha256, plates, résumé}` en mémoire, purge |
| `commands` | pause, resume, stop, `project_file`, gcode températures, réglage slot AMS |
| `redact` | masque `accessCode` et `serial` sur toute sortie (stdout, stderr, captures) |

Sous-commande `bambu-helper capture <out.json>` : écrit un rapport brut masqué dans le fichier donné (mode 0600), à relire avant partage. Les échantillons retenus vont dans `docs/samples/<model>-<firmware>.json`.

## 4. État normalisé

```ts
type PluginStateShape = { printers: Record<string, PrinterState> }   // clé : id local ('main' en v1)

type PrinterState = {
  id: string                // id local, jamais le serial
  serial4: string           // 4 derniers caractères, pour l'affichage
  model: 'P1S' | 'P1P' | 'X1C' | 'X1' | 'A1' | 'A1M'
  connection: 'connecting' | 'online' | 'reconnecting' | 'offline' | 'auth_failed' | 'bad_serial' | 'stale'
  commands: 'ok' | 'refused_by_firmware' | 'unknown'
  retry: { attempt: number; nextRetryAt: number } | null
  lastMessageAt: number | null
  job: {
    state: 'IDLE' | 'PREPARE' | 'RUNNING' | 'PAUSE' | 'FINISH' | 'FAILED' | 'UNKNOWN'
    percent: number | null
    remainingMin: number | null
    layer: number | null
    totalLayers: number | null
    file: string | null       // assaini (§7)
    plate: number | null
  }
  temps: { nozzle: Temp; bed: Temp; chamber: number | null }
  ams: Ams[]
  external: Slot | null       // vt_tray
  activeSlot: ActiveSlot
  errors: { code: string; label: string | null }[]
  task: { kind: 'slice' | 'upload'; progress: number | null } | null
}
type Temp = { current: number | null; target: number | null }
type ActiveSlot = { kind: 'ams'; global: number } | { kind: 'external' } | { kind: 'none' }
type Ams = { id: number; humidityLevel: number | null; humidityPct: number | null; temp: number | null; slots: Slot[] }
type Slot = {
  global: number          // ams.id * 4 + local, l'index que veut ams_mapping
  local: number           // 0..3 dans son AMS
  empty: boolean
  type: string | null; brand: string | null; color: string | null
  remain: number | null; presetId: string | null
}
```

Règles :
- `remain = -1` (bobine sans RFID) devient `null`.
- `tray_now` : `254` = bobine externe, `255` = aucun (à confirmer en M1), sinon index global.
- Humidité : selon le firmware, la valeur MQTT est un indice 1 à 5 (`humidity`) ou un pourcentage (`humidity_raw`). Les deux champs sont gardés séparés ; l'UI affiche le pourcentage s'il existe, sinon l'indice (`💧 2/5`). À trancher sur le sample réel.
- AMS lite (A1) et AMS HT ont d'autres ids (HT possiblement à partir de 128) : le calcul de `global` est isolé dans une fonction testée sur samples.
- Champ absent du firmware ou du modèle : `null`, affiché `--`.

Les noms de champs MQTT viennent de la doc communautaire. Le schéma est figé seulement après capture d'un rapport réel (M1).

## 5. Flux de données

### Démarrage (`session.start`)

1. Binaire : `helperPath` si défini, sinon le cache dans le dossier de données du plugin (`CLAUDE_PLUGIN_DATA`, via `$.process.hookEnv()`).
2. Absent ou périmé : téléchargement par `$.process.run` dans un fichier neuf `bambu-helper.<rand>.tmp` :
   - Unix : `curl -fsSL --proto =https --max-filesize 64M --create-dirs -o <tmp> <url>`, puis `chmod +x <tmp>` (pas de chmod dans `$.fs`).
   - Windows : `curl.exe` (livré avec Windows 10+), même arguments.
   - L'URL pointe sur un tag précis (`bambu-helper-vX.Y.Z`), jamais `latest`.
3. Hash : `sha256sum` / `shasum -a 256` / `certutil -hashfile` via `$.process.run`, comparé à la table épinglée. Écart : fichier supprimé, refus, message clair, rien n'est exécuté. OK : rename atomique vers le nom final.
4. Hash revérifié juste avant chaque `$.process.open`. Limite assumée : ça réduit la fenêtre, ça ne protège pas d'un attaquant qui peut écrire arbitrairement dans le dossier de l'utilisateur.
5. `$.process.open` du helper avec les variables `BAMBU_*` (`BAMBU_HOST`, `BAMBU_SERIAL`, `BAMBU_ACCESS_CODE`, `BAMBU_MODEL`, `BAMBU_ID`) posées par-dessus l'environnement hérité du moteur (`PATH`, `HOME` et le reste restent hérités). Jamais en argv. Limite assumée : les hooks `process.spawn` d'autres plugins voient l'`env` de la requête.
6. `hello {version, protocol}`. Protocole incompatible : le mod refuse et demande une mise à jour.
7. Connexion MQTT, `pushall`, état complet. Ensuite un événement `state` après chaque merge, throttlé à 2/s.

### Hashes épinglés sans circularité

Le hash n'existe qu'après le build, donc deux versions séparées :
- Le helper a son propre cycle : build Go matriciel en CI (linux/darwin amd64 et arm64, windows amd64) avec `-trimpath`, `-buildvcs=false`, `-buildid=` et la version par ldflags, toolchain Go épinglée dans `go.mod`. La CI construit deux fois et compare les `checksums.txt`, puis publie les binaires et `checksums.txt` sur le tag `bambu-helper-vX.Y.Z`. GoReleaser n'est pas utilisé (tags préfixés en monorepo réservés à la version Pro).
- `scripts/pin-bambu-helper.sh X.Y.Z` écrit `hooks/pinned.ts` (`{ version, tag, base, assets: { plateforme: { file, sha256 } } }`) depuis `checksums.txt`. Mettre à jour le helper = nouveau commit du mod.
- Une CI vérifie que `pinned.ts` correspond aux assets de la release qu'elle référence (`--check`).
- Les releases ne sont pas signées : l'intégrité repose sur les hashes épinglés dans le dépôt.

### Connexion

- `connecting` → `online` → perte → `reconnecting {attempt, nextRetryAt}` → `online`.
- Backoff 1 s → 30 s. Après 5 min sans succès : `offline`, nouvel essai toutes les 60 s.
- Échec d'authentification : `auth_failed`, message « vérifie le code d'accès (`/plugin configure bambu`) ». Si aucune session n'a jamais fonctionné dans ce processus, le helper s'arrête, plus de retry. Après une session réussie, `auth_failed` reste affiché et le helper réessaie environ toutes les minutes (le code a pu être changé sur l'imprimante).
- Numéro de série incorrect : `bad_serial`, message « numéro de série incorrect : `/plugin configure bambu` ». Le CN du certificat de l'imprimante ne correspond pas au `serial` configuré (erreur `tlsbambu.ErrSerialMismatch`, détectée par `errors.Is` sur l'erreur de connexion). Mêmes règles que `auth_failed` : le helper s'arrête si aucune session n'a fonctionné dans ce processus, sinon il réessaie environ toutes les minutes. Ni le serial ni le CN n'apparaissent dans l'erreur.
- Une imprimante idle parle peu : `pushall` après 60 s sans message (rythme à valider en M1, certains firmwares ignorent des `pushall` trop fréquents). Sans réponse : `stale`.
- Commande refusée par le firmware (code d'erreur dans la réponse) : `commands = 'refused_by_firmware'` et message sur le mode développeur (§1).

### Robustesse

- Helper qui plante : relance avec backoff 1 s → 30 s. Au-delà de 5 plantages en 5 min : arrêt, panneau « helper en échec » + dernière ligne de stderr (masquée).
- Reload du mod : le moteur tue le helper, `register` le relance. `$.state` garde le dernier état, marqué `stale` jusqu'au premier message. Un upload interrompu par le reload n'envoie jamais `project_file` ; le panneau affiche « upload interrompu, rien n'a été lancé », et le registre des `sliceId` en mémoire est perdu (il faut re-slicer, les fichiers du job restent sur disque).
- Requêtes mod → helper : timeout 10 s. Upload et slicing sont asynchrones : la requête rend un id tout de suite, la progression arrive en événements.
- Commandes imprimante : le helper attend l'accusé sur `report` avec le même `sequence_id` (5 s). Sans accusé : « envoyé, pas de confirmation de l'imprimante ».

## 5b. Protocole helper <-> mod, version 2

Le helper annonce `{"t":"hello","version":"0.2.0","protocol":2}` ; le mod refuse un autre protocole (phase `incompatible`). Requêtes : une ligne JSON `{id, method, params}` sur le stdin du helper (1 Mio max par ligne, 8 en vol, id de 64 octets au plus). Réponses sur stdout, dans n'importe quel ordre : `{"t":"res","id":..,"result":{..}}` ou `{"t":"res","id":..,"error":{"code":..,"message":..}}` (une réponse de plus de 900 Kio devient `reply_too_large`). Les événements de découpe sont `{"t":"job","job":{jobId,state,percent,message,error,result}}`, au plus un par seconde, plus un à la fin. Les événements d'envoi sont `{"t":"print","print":{printId,phase,percent,acked,error}}` avec `phase` parmi `uploading`, `sending`, `sent`, `failed` (`error` : `{code,message}`). Le helper sort à la fermeture de son stdin.

| Méthode | Paramètres | Résultat |
|---|---|---|
| `presets.list` | `kind?`, `text?`, `machine?`, `all?` | `{items[{kind,name,origin,inherits,compatible}], total, truncated}` (200 max) |
| `presets.detail` | `kind`, `name` | `{kind,name,origin,chain[],entries[{key,value,from}],truncated,allowedOverrides[]}` (500 clés, valeurs coupées à 200) |
| `inspect` | `path` (.3mf, absolu) | `{title,designer,application,sliced,plates[],filaments[],model,nozzle,warnings[]}` |
| `analyze` | `path` (.stl ou .obj, absolu) | `{format,triangles,min,max,size,volumeMm3,warnings[]}` |
| `slice.start` | `path`, `machine`, `process`, `filaments[]`, `plate?`, `overrides?{clé:{value,reason}}` | `{jobId}` |
| `slice.status` | `jobId` | `{jobId,state,percent,message,error,result}` |
| `action.prepare` | `kind` parmi `pause`, `resume`, `stop`, `temp`, `ams_slot`, `print`, et `params` du genre | `{token, kind, summary, ttlSec}` : le helper valide, calcule le récap et rend un jeton à usage unique (10 minutes, un seul à la fois) |
| `action.commit` | `token` | `{sent, acked}` pour une commande directe ; `{printId}` pour `print` (l'envoi continue, voir l'événement `print`) |
| `action.cancel` | `token` | `{cancelled:true}` |
| `print.stage` | `path` (.3mf, absolu) | `{sliceId:"u_...", sha256, external:true}` : copie le fichier dans un dossier de job, le hashe, l'enregistre |
| `print.preview` | `sliceId` | `{sliceId, sha256, external, inspect}` |

`state` vaut `running`, `done` ou `failed`. `result` d'une découpe terminée : `{sliceId, sha256, plates[{index,timeSec,grams[],warnings[]}], machine, process, filaments[], overrides[{key,value,reason}], warnings[]}`.

Codes d'erreur : `bad_params`, `unknown_preset`, `override_refused`, `source_refused`, `busy`, `no_slicer`, `no_studio_dir`, `no_data_dir`, `unknown_job`, `unknown_method`, `bad_request`, `reply_too_large`, `internal` (message fixe `internal error`, le détail va sur stderr), `slicer_timeout` (le slicer a dépassé son délai de 10 minutes), `slicer_refused`, `slicer_failed`, `no_export`, `cancelled`.

Codes d'erreur des actions (réponses de `action.*`, `print.*`, ou champ `error` d'un événement `print`) :

| Code | Sens |
|---|---|
| `action_busy` | une autre action attend déjà sa confirmation |
| `no_pending` | jeton inconnu, déjà utilisé ou annulé |
| `expired` | jeton de plus de 10 minutes : redemander |
| `out_of_bounds` | valeur hors des bornes du §7 |
| `bad_params` | paramètre invalide (dont un slot ou un mapping AMS absent des unités en direct) |
| `unknown_slice` | `sliceId` inconnu (registre perdu au redémarrage) : redécouper |
| `external_refused` | 3MF externe : seule la commande tapée peut l'imprimer |
| `plate_unsliced` | la plaque n'existe pas ou n'est pas slicée |
| `start_gcode_generic` | le G-code de la plaque ne charge aucun filament avant la première couche (aucune ligne `M620 S` avant le premier `;LAYER_CHANGE`) : le G-code de démarrage n'est pas celui de l'imprimante. Refusé par `print.preview` et `action.prepare` pour une découpe du helper, et pour un 3MF externe imprimé depuis l'AMS ; la découpe porte aussi l'avertissement `start_gcode_generic` : redécouper |
| `file_changed` | le hash a changé depuis la confirmation, rien n'est envoyé |
| `print_busy` | un envoi est déjà en cours |
| `offline` | imprimante non connectée |
| `printer_busy` | l'imprimante n'est pas `IDLE`, `FINISH` ou `FAILED` au moment de l'envoi |
| `printer_error` | l'imprimante signale une erreur (HMS ou `print_error`) |
| `printer_refused` | l'accusé de l'imprimante dit « échec » |
| `refused_by_firmware` | accusé de refus du firmware, mode développeur probablement coupé |
| `send_failed` | commande jamais publiée |
| `send_unknown` | publiée sans réponse (connexion perdue), peut-être exécutée : vérifier l'imprimante |
| `state_unknown` | erreur interne pendant l'envoi de `project_file` : peut-être envoyé, vérifier l'imprimante |
| `upload_failed` | le téléversement FTPS a échoué, rien n'a été lancé |

`unknown_preset`, `no_studio_dir` et `source_refused` servent aussi aux actions (preset de filament d'un réglage de slot, fichier source). `printer_busy`, `printer_error`, `state_unknown`, `upload_failed` et `cancelled` ne passent que par l'événement `print`. Le mod n'a pas de libellé français pour `printer_busy`, `printer_error` et `state_unknown` : il affiche `erreur <code>` suivi du message du helper. Côté mod, `timeout` et `helper_gone` sont ses propres codes (pas de réponse du helper, helper arrêté) : un job `running` dont le helper a disparu est affiché `failed` avec `helper_gone`.

## 6. Pipeline d'impression de bout en bout

```
modèle (STL / STEP / OBJ / 3MF)
  → 1. analyse       bambu_analyze : bbox, volume, plates (package mesh, --info du CLI en complément)
  → 2. config        Claude choisit machine / filament(s) / process selon l'intention et l'AMS chargé
  → 3. réglages      overrides sur liste blanche, chacun avec sa raison
  → 4. slicing       bambu_slice → jobId ; bambu_slice_status → sliceId quand fini
  → 5. revue         temps, grammes par filament, avertissements du slicer
  → 6. confirmation  bambu_print(sliceId) → $.ui.ask avec le récap complet et le sha256
  → 7. impression    re-hash, upload FTPS, project_file
  → 8. suivi         panneau + $.prompt.submit sur événements
```

### Slicing

- Exécutable : `userConfig.slicerPath`, sinon détection (`bambustudio`, `bambu-studio` dans le PATH, AppImage, emplacements macOS et Windows). Jamais fourni par Claude. **Pas de Flatpak en 0.2** : il ignore l'environnement minimal et le `HOME` jetable et s'accorde des dossiers ; la détection le reconnaît et refuse avec un message qui demande `slicerPath`.
- Entrée : Claude donne un chemin source (`.stl`, `.obj`, `.3mf`, `.step` ou `.stp`). Un STL, un OBJ ou un STEP prend un seul filament en 0.2 (plusieurs filaments exigent un 3MF, dont les ids de filament viennent du projet) ; au plus 16 filaments et 20 overrides, refusés au-delà. Le helper refuse les liens symboliques, borne la taille (200 Mo), copie la source dans le job et ne travaille que sur la copie.
- Presets : uniquement des noms, résolus par le helper dans `bambuStudioDir` (user puis system), aplatis (héritage résolu) avant d'être écrits dans le job, avec `from:"system"`, `instantiation:"true"` et sans `inherits` (le slicer refuse un preset aplati `from:"User"` avec -17). Un preset brut non aplati est chargé sans résolution d'héritage. Aucun chemin de preset fourni par Claude.
- Le helper construit l'argv : `--datadir <job>/datadir` (dossier vide, isole la config du slicer), `--slice <plate|0>` (0 pour un STL ou un OBJ), `--skip-useless-pick`, `--load-settings "machine.json;process.json"` et `--load-filaments "f1.json;f2.json"` en **noms relatifs** au dossier du job (cwd du slicer, aucun `;` ne peut venir d'un nom de dossier), `--export-3mf out.3mf` (**relatif** à `--outputdir`, un chemin absolu y est concaténé et échoue), `--outputdir <job>/out`, `--pipe <fifo>`. `--load-filament-ids` n'est pas utilisé en 0.2. Sortie imposée dans le job. Claude ne passe que des valeurs structurées. Le résultat vient de `result.json` (le code de sortie du process n'est pas fiable seul).
- Une valeur d'énumération inconnue n'est pas refusée par le slicer : il la remplace en silence par le défaut. Le helper valide donc lui-même chaque énumération de la liste blanche avant l'argv (28 valeurs vérifiées contre le CLI réel).
- Env du slicer : liste blanche (`PATH`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TZ`) et un `HOME` jetable dans le dossier du job, **sans** les variables du code d'accès et du serial, ni `DISPLAY` ni `WAYLAND_DISPLAY` : avec `--skip-useless-pick` le CLI n'a besoin d'aucun display (le xvfb envisagé est inutile).
- **Pas de `sandbox: true`** (écart assumé) : c'est le helper qui lance le slicer, et le moteur ne confine que ce qu'il lance lui-même. Le slicer garde les droits, le réseau et le disque de l'utilisateur (risque résiduel documenté : un gros binaire C++ qui parse un fichier non fiable). Compensé par l'environnement réduit, le `HOME` et le `--datadir` jetables, le dossier de job comme répertoire courant, un groupe de process tué à l'échéance, à l'arrêt du helper et (Linux) si le helper meurt. Aucune sortie hors de `CLAUDE_PLUGIN_DATA`, le dossier de Bambu Studio n'est que lu.
- Dossier de job : `<plugin data>/jobs/<jobId>/`. Les 32 derniers jobs terminés sont gardés (mémoire et disque, avec leur copie de source jusqu'à 200 Mo), les dossiers de plus de 7 jours ou au-delà de 32 sont purgés au démarrage du helper. Un seul job à la fois (`busy` sinon). Les `sliceId` vivent en mémoire du helper et sont perdus au redémarrage.
- `slice.start` est bon marché : il valide les paramètres, les plafonds, l'extension, le slicer et la liste blanche, et rend le `jobId`. La lecture du dossier Studio, la copie bornée avec son sha256 et l'ouverture du 3MF se font dans le job : leurs échecs (`unknown_preset`, `source_refused`, `override_refused` sur la plage de buse) arrivent par `slice.status`.
- Timeout 10 min, asynchrone : `bambu_slice` rend `jobId`, `bambu_slice_status(jobId)` rend la progression puis `{ sliceId, sha256, plates, time, grams[], warnings[] }`.
- Vérifié en M5 sur l'AppImage 2.8.4 : pas de display requis avec `--skip-useless-pick`, le 3MF exporté contient le G-code de plaque. Flatpak non vérifié. L'impression du 3MF exporté se vérifie en M6.

### Liste blanche des overrides (v1)

| Domaine | Clés |
|---|---|
| Couches | `layer_height`, `initial_layer_print_height`, `top_shell_layers`, `bottom_shell_layers` |
| Parois | `wall_loops` |
| Remplissage | `sparse_infill_density`, `sparse_infill_pattern` |
| Supports | `enable_support`, `support_type`, `support_threshold_angle`, `support_interface_top_layers` |
| Adhérence | `brim_type`, `brim_width` |
| Vitesses | `outer_wall_speed`, `inner_wall_speed`, `sparse_infill_speed` |
| Finition | `ironing_type` |
| Températures | `nozzle_temperature`, `hot_plate_temp` (et variantes de plaque), dans les bornes du §7 |

Clé hors liste : refus. Les noms exacts sont confirmés contre les presets réels (M3). Extension : les variantes `_initial_layer` de `nozzle_temperature` et des plaques font partie de la liste (lecture large de « variantes de plaque »). `brim_type` n'est dans aucun preset système mais est une vraie clé du CLI. Les presets exposent 17 clés de process et 10 de filament.

### `project_file` et `ams_mapping`

Confirmé sur la P1S (firmware 01.10.00.00) le 2026-12-14 avec la charge exacte du mod : accusé de succès, l'imprimante passe `PREPARE` puis `RUNNING`.
- `param` : `Metadata/plate_<n>.gcode` ; `url` : `ftp:///<fichier>.3mf` (variante `file:///sdcard/...` sur X1) ; `subtask_name` ; `use_ams` ; `ams_mapping`. Le nom du fichier envoyé est choisi par le helper (`bambu-<8 hex>.3mf`).
- `ams_mapping` : tableau indexé par l'id de filament du 3MF moins 1, valeur = `Slot.global`, `-1` pour un filament absent, longueur = nombre de filaments du 3MF. Produit par `match.ts` à partir de la correspondance validée, affiché dans le récap. Encore à confirmer en C15 : la valeur pour la bobine externe (`254` envoyé par le mod, `-1` possible selon firmware).

Le désaccord entre les filaments d'un 3MF et l'AMS chargé est un **avertissement** à l'inspection (`bambu_inspect_3mf`) et un **refus** à l'impression (Plan C).

### Vérifications avant impression

Affichées dans la confirmation, puis **revérifiées au moment de l'envoi** (la confirmation peut attendre longtemps) :
- Connexion `online`, `commands` différent de `refused_by_firmware`.
- Imprimante en `IDLE`, `FINISH` ou `FAILED`. `UNKNOWN`, `PREPARE`, `RUNNING`, `PAUSE` : refus.
- Chaque filament requis a un slot compatible (type identique, couleur proche) ; sinon avertissement explicite par filament.
- Plate choisie existe et est slicée.
- Températures dans les bornes du §7.
- Pas d'autre confirmation `bambu` en attente : une seule à la fois, la seconde est refusée.

Upload FTPS en échec ou hash différent du registre : aucune commande MQTT envoyée. Après `project_file`, si `gcode_state` ne passe pas à `PREPARE`/`RUNNING` en 60 s : avertissement sous forme de toast.

Le FTPS est implicite, avec reprise de session TLS exigée sur le canal de données (le client vérifie `DidResume`). Sur la P1S, l'imprimante n'envoie le `226` qu'après la fermeture complète de la connexion de données (FIN TCP) : un `close_notify` TLS seul ne suffit pas.

### Suivi

`watch.ts` appelle `$.prompt.submit` sur :
- première couche terminée ;
- nouveau code `print_error` ou HMS ;
- `PAUSE` non demandée par le mod ;
- `FINISH` ou `FAILED` ;
- perte de connexion pendant une impression.

Règles :
- Contenu : uniquement des énumérations et des nombres (`état`, `code`, `pourcentage`, `couche`), jamais de texte venant de l'imprimante ou d'un fichier. Format fixe, validé par une expression avant l'envoi : `[bambu] événement=FINISH job=<sliceId court> durée=2h14`. Événements : `PREMIERE_COUCHE`, `ERREUR`, `PAUSE`, `FINISH`, `FAILED`, `CONNEXION_PERDUE`.
- Dédoublonnage : un événement donné par impression au plus une fois ; codes HMS identiques fusionnés sur 5 min.
- Session occupée : l'événement est mis en file et soumis au prochain tour libre ; un `FINISH` en file remplace les progrès plus anciens.
- Pas de session interactive (`-p`) : pas de `prompt.submit`, l'événement reste visible dans le panneau.
- Option `userConfig.notify_claude` (oui par défaut, snake_case comme les autres options du mod) pour couper le coût en tokens.
- Le message est soumis par `$.prompt.submit` sans `await`, seulement si l'option est active, la session interactive et aucun tour en cours.

Claude peut diagnostiquer avec les outils de lecture. Toute action qu'il propose passe par la confirmation : il ne réagit jamais seul.

## 7. Sécurité et confirmations

### Qui confirme quoi

| Source | Action | Confirmation |
|---|---|---|
| Outil Claude | lecture (`status`, `ams`, `presets`, `preset_detail`, `inspect_3mf`, `analyze`, `slice_status`) | non |
| Outil Claude | `bambu_slice` (copie et sortie imposées dans le job) | non (auto-autorisé, comme les lectures) |
| Outil Claude | `bambu_print(sliceId)`, `bambu_stop`, `bambu_set_temp`, `bambu_set_ams_slot` | **toujours** |
| Outil Claude | `bambu_pause`, `bambu_resume` | **toujours** (réversibles, mais venant du modèle) |
| Commande tapée | `/bambu pause`, `/bambu resume` | **oui** |
| Commande tapée | `/bambu print <fichier>`, `/bambu stop`, `/bambu temp`, `/bambu ams-slot` | **oui**, avec récap |
| Bouton du panneau | `pause`, `reprise`, `stop` | **oui** (`$.ui.ask`, jamais une simple pression) |

**Écart à la version initiale de cette spec (décision de l'utilisateur, 2026-12-14) :** toute écriture est confirmée quelle que soit sa source. La version initiale laissait passer `/bambu pause`, `/bambu resume` et le bouton `pause` sans question. Ce n'est plus le cas : il n'est pas établi qu'aucun autre plugin ne peut déclencher un `ui.press` du panneau, et une confirmation de plus coûte moins qu'une pause non voulue.

**Origine de la commande.** Une sous-commande d'écriture de `/bambu` ne s'exécute que si l'événement `command.run` porte `origin.kind === 'composer'` (tapée par la personne). Les origines `plugin`, `sdk`, `bridge` (téléphone, Remote Control) et absente sont refusées, rien n'est envoyé. Conséquence : depuis le téléphone, `/bambu stop` ne marche pas (point ouvert, à confirmer avec l'utilisateur en C15).

**Deux temps.** Le mod appelle `action.prepare` (le helper valide, calcule le récap et rend un jeton à usage unique de 10 minutes, un seul à la fois), pose `$.ui.ask`, puis appelle `action.commit` avec le jeton. Un refus ou une annulation appelle `action.cancel` et rien ne part sur MQTT. L'état est contrôlé avant `prepare` et encore après la réponse ; pour une impression, le plan AMS est recalculé après la réponse et tout écart est un refus. Le helper ne publie que `pushall` de lui-même : `action.commit` est son seul autre chemin de publication.

**Mode développeur.** Les commandes LAN exigent le mode développeur sur la P1S en firmware 01.10.00.00. Sans lui, le firmware répond à la commande par un accusé sans `result`, de la forme `{"command":"pause","err_code":84033543,"sequence_id":"..."}` (84033543 = `0x05024007`). Le helper le classe `refused_by_firmware` ; le mod dit « active le mode développeur (LAN) sur l'imprimante ».

- `bambu_slice` n'écrit que sous `CLAUDE_PLUGIN_DATA`, ne lit le dossier de Bambu Studio qu'en lecture seule et n'envoie rien à l'imprimante : les confirmations restent attachées aux actions d'imprimante.
- Les outils auto-autorisés (lectures et `bambu_slice`) acceptent n'importe quel chemin absolu : la règle `Read` deny du moteur ne s'applique pas à un outil de mod, ils la **contournent**. Atténuations : le mod refuse les chemins qui passent par `.ssh`, `.gnupg` ou `.aws` (sans tenir compte de la casse), le helper impose l'extension (`.3mf`, `.stl`, `.obj`, `.step`, `.stp`), refuse les liens et borne la taille.
- `bambu_print` accepte un `amsSlots` facultatif (un id de plateau global par filament du 3MF, `unité*4+slot`, ou `"external"`) : Claude peut **choisir** les slots, la personne les confirme dans le récap (`Filament N -> AMS x slot y`, tel que choisi) et le helper les valide contre l'AMS en direct et le nombre de filaments de la plaque (`bad_params`, il reste l'autorité). Le mod vérifie la forme et la longueur ; un slot vide ou absent est un refus, un type différent ou une couleur éloignée un avertissement du récap. Sans `amsSlots`, la correspondance automatique s'applique (même matière d'abord, puis couleur la plus proche). Après la réponse, le plan est recalculé et le contenu des slots choisis recontrôlé : tout écart est un refus. `allowExternal` (fichier non slicé ici) et les règles sur `sliceId` ne changent pas. `/bambu print` accepte `slots=ID,...` (`ext` pour la bobine externe).
- `bambu_print` n'accepte **que** un `sliceId` du registre du helper. Un 3MF externe (MakerWorld, export Studio) ne peut être imprimé que par `/bambu print <fichier>` tapé par l'utilisateur ; le récap l'affiche alors « non slicé ici, G-code non vérifié ».
- Le récap contient le sha256 court du fichier ; l'upload re-hashe et refuse en cas d'écart.
- La confirmation est dans le handler de l'outil, pas dans un hook externe.
- Les boutons du panneau passent par `ui.press` du moteur ; à vérifier qu'aucun autre plugin ni le modèle ne peut les déclencher. Tant que ce n'est pas vérifié, la garantie repose sur `$.ui.ask` pour `pause`, `reprise` et `stop`.

### Réponse à `$.ui.ask`

- Options fixes : `["Annuler", "Imprimer"]` (ou « Arrêter », « Appliquer » selon l'action).
- Seule l'égalité exacte avec le label d'action vaut oui. Toute autre réponse (texte libre « Other », libellé proche, rejet, pas de personne, `-p`) vaut refus, et rien n'est envoyé. Claude reçoit « refusé par l'utilisateur, rien n'a été envoyé ».
- Limite connue : un texte libre exactement égal au libellé de l'option vaut oui, le moteur ne distingue pas une saisie d'un clic. Le risque est qu'une personne tape le libellé, ce qui est son intention.
- Question : l'action réelle d'abord (type, cible, valeurs, fichier + hash), le reste ensuite. Pour une impression, la première ligne ne porte que des données vérifiées (`IMPRIMER plaque N · sha256 <12> sur <modèle> (…serial4) ?`), le fichier et chaque filament suivent sur leur ligne, encadrés par `<untrusted>` et coupés à 60 caractères. Toutes les chaînes non fiables et les raisons d'overrides écrites par Claude passent par `sanitize.ts` et sont bornées en longueur, pour qu'elles ne puissent pas simuler une autre question ni masquer l'action.

### Bornes de température

- Bornes dures : buse ≤ 300 °C, plateau ≤ 110 °C, refus au-delà.
- Si un filament est actif ou visé : plage `nozzle_temperature_range_low/high` de son preset.
- Sans filament connu (`temp` à l'arrêt, slot vide) : bornes dures seulement, affichées comme telles dans le récap.

### Chaînes non fiables

Sources : métadonnées 3MF (titre, designer, description), noms de fichiers, plates, objets, presets, filaments, `subtask_name`, libellés HMS, sortie du slicer.
- Champs en liste blanche : la description 3MF brute n'est jamais exposée.
- Longueur bornée (120 caractères par champ), caractères de contrôle et retours à la ligne retirés.
- Dans les résultats d'outils, ces valeurs sont encadrées comme données (`<untrusted field="...">`).
- Jamais dans un `$.prompt.submit` (voir §6 Suivi).

### Secrets

- `accessCode` et `serial` : champs `userConfig` sensibles (credential store, `/plugin configure bambu`).
- Passés au helper par env uniquement. Jamais dans l'argv, `$.state`, les logs, les samples, le panneau (`serial4` seulement), ni dans l'env des enfants du helper (slicer).
- `redact` côté helper sur toute sortie ; test qui grep stdout, stderr et samples pour les deux valeurs.

### TLS

- Le certificat de l'imprimante a CN = serial, sans SAN (à confirmer en M1). Go ignore le CN pour la vérification d'hôte depuis 1.15 : la vérification standard échoue.
- Donc : `InsecureSkipVerify: true` **obligatoirement accompagné** de `VerifyConnection`, qui fait la vérification de chaîne contre la CA Bambu embarquée (`x509.Verify` avec un pool dédié) et la comparaison du CN avec le serial. Aucun chemin de code sans cette vérification. Même config pour MQTT et FTPS (`tlsbambu`).
- Tests : faux serveur avec mauvaise CA, faux serveur avec bon CA et mauvais CN, les deux refusés.

### Mode sans imprimante

Le helper démarre même sans `host`, `serial` ni `access_code` : le pont MQTT ne démarre pas (le helper ne sort plus avec le code 2), le serveur de requêtes tourne, la phase du mod est `no_printer` et le panneau affiche « Imprimante non configurée » en gardant la carte de découpe. Presets, inspection 3MF et découpe marchent. Sans `model`, une découpe nomme le preset de machine (paramètre requis de `slice.start`).

### Réseau et fichiers

- LAN uniquement. Rien n'écoute sur la machine locale.
- 3MF et modèles non fiables : extraits dans le job, jamais exécutés, taille totale et nombre d'entrées du zip bornés (zip bomb), chemins normalisés et confinés au job (zip slip), liens symboliques refusés.
- Binaire du helper : voir §5 (hash épinglé, fichier neuf, rename atomique, revérification avant exec).

## 8. Interface

Textes en français. Style aligné sur les mods `remind` et `flightdeck` : cartes `borderStyle="round"` colorées par clés de thème (`suggestion`, `warning`, `error`, `success`), en-tête `NOM · état` en gras avec valeur à droite, lignes secondaires en `dimColor` séparées par ` · `, `wrap="truncate"` partout, pied `✓ màj HH:MM`.

### Panneau

```
            BAMBU · P1S · en ligne
╭──────────────────────────────────────────╮
│ IMPRESSION · 62%              1h14 rest. │
│ benchy_PLA.3mf · plate 1 · c87/140       │
│ ──●•───────────────────●•────────────── │
│ buse 220/220° · plateau 55/55° · ch. 31° │
╰──────────────────────────────────────────╯
╭──────────────────────────────────────────╮
│ AMS 1 · 4 slots             💧 2/5 · 28° │
│ ▶ 1 ■ PLA Basic · bleu           78%     │
│   2 ■ PLA Matte · blanc          40%     │
│   3 ■ PETG HF · noir              ?      │
│   4   vide                               │
│ ext ■ TPU · rouge                 --     │
╰──────────────────────────────────────────╯
[pause] [stop]
✓ màj 18:42 · il y a 2s
```

- Bordure de la carte impression : `suggestion` en cours, `warning` en pause, `error` sur erreur, `success` sur `FINISH`.
- Rail animé façon flightdeck sous la carte en `RUNNING`, ligne fixe grisée sinon.
- Pastille `■` : couleur du slot (`Text backgroundColor`, RRGGBBAA → hex). Slot actif `▶`. Reste inconnu `?`.
- Erreur : carte `error` avec code et libellé si connu.
- Hors ligne / stale : dernier état grisé, « hors ligne depuis 3 min ».
- `refused_by_firmware` : carte `warning` « commandes refusées, mode développeur ? ».
- Slicing ou upload en cours : carte dédiée avec barre de progression.
- Pas configuré : « `/plugin configure bambu` ».

### Status line

`🖨 62% · 1h14 · c87/140`, `🖨 idle`, `🖨 hors ligne`. Le texte reste lisible sans l'emoji.

### Commandes `/bambu`

| Commande | Effet |
|---|---|
| `status` | résumé texte |
| `ams` | tableau des slots |
| `presets [machine\|filament\|process] [nom]` | liste filtrée ou détail (valeur effective + origine de chaque clé) |
| `inspect <fichier.3mf>` | plates, objets, filaments, correspondance AMS |
| `print <fichier.3mf> [plate]` | récap + confirmation (seul chemin pour un 3MF externe) |
| `pause` / `resume` | confirmation |
| `stop` | récap + confirmation |
| `temp buse\|plateau <°C>` | bornes + confirmation |
| `ams-slot <global> <preset filament> [couleur]` | réglage d'un slot + confirmation |
| `panel` | rouvre le panneau |

### Outils pour Claude

| Outil | Entrée | Type |
|---|---|---|
| `bambu_status`, `bambu_ams` | aucune | lecture |
| `bambu_error_info` | `code` (8 ou 16 hex, underscores permis) | lecture : sens d'un code d'erreur d'après les tables HMS de Bambu Studio (`<dossier Studio>/hms/hms_en_*.json`, lecture seule, 6 fichiers de 4 MiB au plus, texte cadré `<untrusted field="hms">`) ; `bambu_status` ajoute une ligne « Erreur » avec le même sens, les réveils restent un texte fixe avec le code seul |
| `bambu_presets` | `kind?`, `query?`, `machine?`, `all?` | lecture |
| `bambu_preset_detail` | `kind`, `name` | lecture |
| `bambu_inspect_3mf`, `bambu_analyze` | `path` | lecture |
| `bambu_slice` | `path`, `machine`, `filaments[]`, `process`, `overrides{}`, `plate?` | job asynchrone, sans confirmation |
| `bambu_slice_status` | `jobId` | lecture |
| `bambu_print` | `sliceId`, `plate` | action, confirmation |
| `bambu_pause`, `bambu_resume`, `bambu_stop` | aucune | action, confirmation |
| `bambu_set_temp` | `target: 'nozzle'\|'bed'`, `celsius` | action, confirmation |
| `bambu_set_ams_slot` | `slot` (global), `filamentPreset`, `color?` | action, confirmation |

`bambu_set_ams_slot` envoie le réglage de bobine (type, couleur, `tray_info_idx`, températures min/max du preset ; commande `ams_filament_setting` à confirmer en M6). Il ne déplace pas de filament.

### `userConfig`

| Champ | Type | Défaut |
|---|---|---|
| `host` | string | (requis) |
| `serial` | sensible | (requis) |
| `accessCode` | sensible | (requis) |
| `model` | option | `P1S` |
| `nozzle` | option | `0.4` |
| `bambuStudioDir` | string | détecté selon l'OS |
| `slicerPath` | string | détecté |
| `helperPath` | string | vide (téléchargement) |
| `notify_claude` | booléen | oui |

Dossiers Bambu Studio par défaut : `~/.config/BambuStudio/` (Linux), `~/Library/Application Support/BambuStudio/` (macOS), `%APPDATA%\BambuStudio\` (Windows). Presets utilisateur dans `user/<id>/{machine,filament,process}/`, profils fournis dans `system/`.

## 9. Jalons et découpage en plans

Trois plans, chacun livrable seul.

### Plan A : v0.1, lecture seule publiable

| Jalon | Contenu | Critère d'acceptation |
|---|---|---|
| M0 maquette | mod complet côté UI (panneau, status line, `/bambu` lecture, outils lecture) avec un faux helper qui rejoue des états | le panneau suit les états rejoués (impression, pause, erreur, hors ligne) sans reload ; `claude plugin validate`, `tsc`, `claude plugin test` passent ; vérif que `onPress` n'est pas déclenchable par le modèle |
| M1 lecture MQTT | `tlsbambu`, `mqtt`, `state`, `redact`, `capture` | Wi-Fi de l'imprimante coupé puis rétabli : `reconnecting`/`offline` puis `online` seul ; sample réel dans `docs/samples/` ; mauvaise CA et mauvais CN refusés ; aucun secret en sortie (test grep) ; mode développeur requis ou non : noté |
| M2 distribution | GoReleaser reproductible, `hashes.json`, bootstrap curl + hash + chmod + rename, `helperPath` | install propre sur machine vierge (Linux, macOS) ; asset altéré = refus sans exécution ; CI qui compare la table du mod aux assets |

### Plan B : presets, 3MF, slicing

| Jalon | Contenu | Critère d'acceptation |
|---|---|---|
| M3 presets | scan, `inherits`, aplatissement, filtre, noms de clés de la liste blanche confirmés | 3 presets user hérités : valeurs effectives identiques à Bambu Studio |
| M4 inspection | `threemf`, `mesh`, `match.ts`, `sanitize.ts` | 3MF 2 filaments avec un seul slot compatible : avertissement clair ; fixtures zip slip / zip bomb refusées ; métadonnées piégées neutralisées |
| M5 slicing | `slicer`, `jobs`, `bambu_slice` / `bambu_slice_status`, env minimal | STL + intention → 3MF slicé avec temps et grammes ; override hors liste refusé ; source et dossier Bambu Studio intacts (hash) ; env du slicer sans secret |

### Plan C : actions et suivi

| Jalon | Contenu | Critère d'acceptation |
|---|---|---|
| M6 actions gardées | `ftps` (session TLS réutilisée), `project_file` + `ams_mapping`, pause/resume/stop, températures, slot AMS, confirmations | appel d'écriture sans oui exact bloqué ; « Other » = refus ; annulation = rien envoyé (log MQTT) ; fichier modifié après confirmation = refus ; impression test d'une minute sous surveillance |
| M7 suivi | `watch.ts`, `$.prompt.submit`, dédoublonnage, file | STL → une seule confirmation → `FINISH`, Claude réveillé sur « première couche » puis « FINISH » sur une session inactive ; aucun texte libre dans les messages soumis |

M5 peut avancer en parallèle de M3/M4 une fois les noms de clés confirmés.

## 10. Tests

- Go : tests unitaires par package. Golden files de normalisation construits depuis les samples réels. Broker MQTT en mémoire (mochi-mqtt) pour reconnexion et `sequence_id`. Faux serveur FTPS implicite avec exigence de reprise de session. Faux serveurs TLS (mauvaise CA, mauvais CN). Fixtures 3MF, dont zip slip, zip bomb et métadonnées piégées.
- Mod : `claude plugin test` avec le faux helper. Chemins de confirmation couverts : oui exact, non, « Other », rejet, personne pour répondre, double confirmation simultanée, état changé entre récap et envoi.
- Réel : M1, M6 et M7 seulement, sur l'imprimante, quelqu'un présent.

## 11. Points à vérifier pendant l'implémentation

| Point | Jalon |
|---|---|
| Mode développeur pour les commandes sur P1S. ~~Encore ouvert~~ vérifié en C7 (2026-12-14, firmware 01.10.00.00) : requis, le firmware refuse la commande avec `err_code` 84033543 (`0x05024007`) et sans `result`. Encore ouvert : la lecture sans mode développeur (la capture de M1 a été faite avec), les autres modèles | M1, C7 |
| CN et SAN du certificat, chaîne CA. Vérifié sur une vraie P1S (2026-12-13) : le CN du certificat imprimante égale le serial, pas de SAN, la chaîne se vérifie contre la CA BBL (racine 2022) de `resources/cert/printer.cer` de Bambu Studio | M1 |
| Format de `pushall`, rythme toléré, réponses partielles sur P1 (encore ouvert : le rythme) | M1 |
| Humidité, `tray_now`, ids AMS. Vérifié sur une vraie P1S (2026-12-13) : l'humidité envoie l'indice (`humidity`) et le pourcentage (`humidity_raw`) ; `tray_now` est l'index global (unité*4+local) pour un AMS standard ; une bobine externe vide a `tray_type` "". Encore ouvert : ids AMS lite et AMS HT | M1 |
| Température de chambre. Vérifié sur une vraie P1S (2026-12-13) : `chamber_temper` vaut 5 en impression (pas de capteur), donc la chambre n'est affichée que pour X1/X1C, `null` ailleurs | M1 |
| Lecture MQTT locale en mode cloud. Vérifié sur une vraie P1S (2026-12-13) : la lecture marche alors que l'imprimante est en mode cloud (`print_type` "cloud"), le mode LAN seul n'est pas requis pour lire | M1 |
| Version du firmware. La P1S vérifiée tourne en 01.10.00.00 (lu sur l'écran de l'imprimante, absent du rapport MQTT : `upgrade_state.module` est vide) | M1 |
| Toolchain du helper : Go 1.27.5 (`go 1.25.0` dans `go.mod`, paho 1.5.2) ; les builds locaux passent par `helper/mise.toml` et `mise exec --`, le Makefile impose `GOTOOLCHAIN=local` | B1 |
| Mode des fichiers créés par `curl` dans le dossier de données, chmod OK sur macOS (encore ouvert) | M2 |
| ~~`--load-settings` avec presets aplatis, noms exacts des clés de la liste blanche~~ vérifié 2026-12-13 | M3 |
| ~~Display requis par le CLI, 3MF exporté~~ : pas de display avec `--skip-useless-pick`, 3MF exporté avec G-code de plaque ; Flatpak non vérifié (refusé en 0.2) ; impression du 3MF exporté vérifiée en M6 | M5 |
| Templates G-code séparés depuis Studio 2.x : `system/BBL/machine/<préréglage> template <clé>.json` (`machine_start_gcode`, `change_filament_gcode`, `layer_change_gcode`, `machine_end_gcode`, `time_lapse_gcode`, `wrapping_detection_gcode`), absents des préréglages eux-mêmes. Le helper les fusionne à chaque niveau de la chaîne `inherits` (la clé propre au niveau l'emporte), ignore ceux dont le `name` ou la clé ne correspond pas, et ne les liste pas comme préréglages. Sans cela, le G-code générique de `fdm_machine_common` partait à l'imprimante (constaté sur une P1S : aucun slot AMS chargé). Garde-fou : marqueur `M620 S` avant la première couche | M5 |
| ~~Format de `project_file`~~ confirmé en C7 (2026-12-14, P1S) : `url` `ftp:///nom.3mf`, `bed_type` `auto`, `ams_mapping` indexé par filament, accusé de succès puis `PREPARE` et `RUNNING`. Pause, reprise et arrêt confirmés aussi (`result` `success`). Encore ouvert, à vérifier en C15 : `ams_filament_setting` (pas capturé), la valeur de `ams_mapping` pour la bobine externe (`254` ou `-1`), la `layer_num` de fin de première couche (le mod détecte à `layer_num >= 2`), l'arrêt par la commande du mod | M6 |
| ~~Reprise de session TLS exigée sur le canal de données FTPS~~ vérifié en C7 (2026-12-14, P1S) : le téléversement marche avec la reprise ; le `226` n'arrive qu'après la fermeture complète de la connexion de données | M6 |
| ~~Abonnement au topic `request`~~ constaté en C7 : l'imprimante coupe un client abonné à `device/<serial>/request`. Le helper n'écoute que `report` ; la preuve « seulement des `pushall` publiés » repose sur les tests du broker en mémoire | M6 |
| Comportement de `$.prompt.submit` sur session occupée (encore ouvert : le mod ne s'y fie pas, il tient sa file et ne soumet que sur session libre ; à observer en C15, avec la valeur de `interactive` après un rechargement à chaud) | M7 |

## 12. Références

- OpenBambuAPI, protocole MQTT : https://github.com/Doridian/OpenBambuAPI (`mqtt.md`)
- bambu-printer-manager, référence MQTT et dictionnaire de données : https://synman.github.io/bambu-printer-manager/mqtt-protocol-reference
- bambulab (client Rust, connexion et topics) : https://docs.rs/crate/bambulab/latest
- bambulan (Go, 3MF et AMS) : https://pkg.go.dev/github.com/gonzalop/bambulan
- mcp-3D-printer-server (écarté, utile pour comparer) : https://github.com/DMontgomery40/mcp-3D-printer-server
- Structure JSON de l'AMS : https://community.home-assistant.io/t/bambu-lab-x1-x1c-mqtt/489510

Sources communautaires, le protocole bouge avec les firmwares : toujours confirmer sur des données réelles.
