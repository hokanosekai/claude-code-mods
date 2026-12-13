# Spec : mod `bambu`

Mod Claude Code qui pilote une imprimante Bambu Lab en LAN, de A à Z : choix des presets, slicing headless, impression, suivi. Claude fait le travail, l'utilisateur garde la main sur tout ce qui bouge l'imprimante.

Statut : design validé le 2026-12-13, pas encore implémenté. Testé sur une P1S + AMS.

## 1. Périmètre

### Dans la v1

- Statut en direct : état, progression, temps restant, couche, fichier, températures (buse, plateau, chambre), erreurs HMS.
- AMS : slots (type, couleur, reste estimé, slot actif), humidité et température, bobine externe (`vt_tray`).
- Presets Bambu Studio : liste filtrée par modèle et buse, détail avec valeurs effectives (héritage `inherits` résolu).
- Inspection 3MF : plates, objets, filaments requis, correspondance avec l'AMS.
- Slicing headless via le CLI de Bambu Studio, avec overrides sur liste blanche.
- Actions gardées : impression, pause, reprise, arrêt, températures, slot AMS.
- Suivi : Claude est prévenu des événements clés d'une impression.

### Hors v1

- Imprimantes non Bambu (le state normalisé laisse la porte ouverte à un autre driver plus tard).
- Plusieurs imprimantes dans l'UI (le state est déjà indexé par numéro de série, voir §4).
- Caméra, cloud Bambu, génération de modèles CAD.
- Écriture dans le dossier de config de Bambu Studio.
- Overrides hors liste blanche, températures hors plage du preset.

### Modèles visés

Bambu en mode LAN : P1S, P1P, X1/X1C, A1, A1 mini. Même protocole MQTT et même FTPS. Les différences (pas de chambre chauffée sur A1, AMS lite) passent par un champ `model` et des champs `null` quand absents.

## 2. Décisions

| Sujet | Décision | Pourquoi |
|---|---|---|
| MCP tiers (`mcp-3D-printer-server`) | non, tout dans le mod | une seule install, une seule connexion MQTT, garde-fous non contournables, pas de surface `MCP_ALLOW_EXECUTABLE_ARG` |
| Langage du helper | Go | binaire statique ~10 Mo, cross-compile trivial, contrôle fin du TLS |
| Distribution du helper | GitHub Releases + sha256 épinglé dans le source du mod, `helperPath` en secours | dépôt léger, racine de confiance = le code du mod |
| `state.json` sur disque | supprimé, état dans `$.state` | plus de MCP à découpler, aucun secret possible sur disque |
| Nombre d'imprimantes | une en UI, schéma `printers[serial]` | coût nul maintenant, pas de casse plus tard |
| Confirmations | selon la source et la réversibilité (§7) | une commande tapée par l'utilisateur vaut intention, un appel de Claude non |
| Slicing | headless via CLI Bambu Studio, dans le périmètre | objectif : Claude pilote de bout en bout |

## 3. Architecture

```
[Bambu] ──MQTT TLS 8883──┐
        ──FTPS 990───────┤
                         ▼
              bambu-helper (Go, enfant du mod)
                  stdin  ◄── requêtes JSON-lines {id, method, params}
                  stdout ──► réponses {id, result|error} + événements {event, ...}
                  exec   ──► bambustudio --slice ... (slicerPath)
                         ▲
                         │ $.process.open
              mod bambu (TS)
               ├─ bootstrap : binaire (cache + sha256) ou userConfig.helperPath
               ├─ $.state : printers[serial]
               ├─ panneau, status line
               ├─ /bambu ...
               ├─ outils pour Claude ($.tool.register) + confirmations ($.ui.ask)
               └─ suivi : messages injectés dans la session
```

Le module du mod n'a ni Node ni réseau direct vers l'imprimante : tout ce qui touche l'imprimante, les fichiers 3MF et le slicer passe par le helper.

### Arborescence

```
mods/bambu/
├── .claude-plugin/plugin.json
├── hooks/
│   ├── hooks.json
│   ├── register.tsx      (wiring : session.start, commandes, outils, rendu)
│   ├── helper.ts         (bootstrap, spawn, protocole, relance)
│   ├── state.ts          (atomes, fraîcheur, connexion)
│   ├── panel.tsx         (panneau)
│   ├── status.ts         (status line)
│   ├── command.ts        (/bambu)
│   ├── tools.ts          (outils Claude)
│   ├── confirm.ts        (récap + $.ui.ask, vérifications avant impression)
│   ├── match.ts          (filaments requis ↔ slots AMS)
│   └── watch.ts          (événements de suivi → session)
├── types/index.d.ts
├── tests/
├── docs/
│   ├── spec.md
│   └── samples/          (rapports MQTT réels, secrets masqués)
└── helper/               (module Go)
    ├── cmd/bambu-helper/
    ├── internal/{mqtt,state,ftps,threemf,presets,slicer,commands,rpc,redact}
    └── .goreleaser.yaml
```

### Helper Go, un package par responsabilité

| Package | Rôle |
|---|---|
| `rpc` | JSON-lines sur stdin/stdout, `hello {version, protocol}`, timeouts |
| `mqtt` | TLS (CA Bambu embarquée + CN = serial), `pushall`, deep merge des rapports partiels, backoff, `sequence_id` |
| `state` | rapport brut → état normalisé |
| `ftps` | upload implicite sur 990, progression |
| `threemf` | plates, objets, filaments requis (`slice_info.config`, `project_settings.config`), extraction en dossier dédié |
| `presets` | scan des dossiers, résolution `inherits` jusqu'à `system/`, filtre modèle/buse |
| `slicer` | construction de l'argv, exécution, `--pipe` pour la progression, lecture du résultat |
| `commands` | pause, resume, stop, `project_file`, gcode températures, slot AMS |
| `redact` | masque `accessCode` et `serial` sur toute sortie (stdout, stderr, captures) |

Sous-commande `bambu-helper capture` : écrit un rapport brut masqué dans `docs/samples/<model>-<firmware>.json`.

## 4. État normalisé

```ts
type PrinterState = {
  serial: string            // jamais affiché en entier : 4 derniers caractères dans l'UI
  model: 'P1S' | 'P1P' | 'X1C' | 'X1' | 'A1' | 'A1M'
  connection: 'connecting' | 'online' | 'reconnecting' | 'offline' | 'auth_failed' | 'stale'
  retry?: { attempt: number; nextRetryAt: number }
  lastMessageAt: number | null
  job: {
    state: 'IDLE' | 'PREPARE' | 'RUNNING' | 'PAUSE' | 'FINISH' | 'FAILED' | 'UNKNOWN'
    percent: number | null
    remainingMin: number | null
    layer: number | null
    totalLayers: number | null
    file: string | null
    plate: number | null
  }
  temps: { nozzle: Temp; bed: Temp; chamber: number | null }
  ams: Ams[]
  external: Slot | null       // vt_tray
  activeSlot: number | null   // tray_now, global (AMS 2 commence à 4)
  errors: { code: string; label: string | null }[]
}
type Temp = { current: number | null; target: number | null }
type Ams = { id: number; humidity: number | null; temp: number | null; slots: Slot[] }
type Slot = { index: number; empty: boolean; type: string | null; brand: string | null; color: string | null; remain: number | null; presetId: string | null }
```

`remain = -1` côté imprimante (bobine sans RFID) devient `null`. Un champ absent du firmware ou du modèle devient `null`, affiché `--`.

Les noms de champs MQTT (`gcode_state`, `mc_percent`, `ams.ams[].tray[]`, `tray_color` RRGGBBAA...) viennent de la doc communautaire. Le schéma est figé seulement après capture d'un rapport réel (M1).

## 5. Flux de données

### Démarrage (`session.start`)

1. Binaire : `helperPath` si défini, sinon le cache. Absent : téléchargement de l'asset de la release correspondant à l'OS/arch. Le sha256 est vérifié à chaque démarrage. Hash différent : refus, message clair, rien n'est exécuté.
2. `$.process.open` du helper. `accessCode` et `serial` passent en variables d'environnement, jamais en argv.
3. `hello {version, protocol}`. Protocole incompatible : le mod refuse et demande une mise à jour.
4. Connexion MQTT, `pushall`, état complet. Ensuite un événement `state` après chaque merge, throttlé à 2/s.

### Connexion

- `connecting` → `online` → perte → `reconnecting {attempt, nextRetryAt}` → `online`.
- Backoff 1 s → 30 s. Après 5 min sans succès : `offline`, nouvel essai toutes les 60 s.
- Échec d'authentification : `auth_failed`, plus de retry, message « vérifie le code d'accès (`/plugin configure bambu`) ».
- Une imprimante idle parle peu : `pushall` après 60 s sans message. Sans réponse : `stale`.

### Robustesse

- Helper qui plante : relance avec backoff 1 s → 30 s. Au-delà de 5 plantages en 5 min : arrêt, panneau « helper en échec » + dernière ligne de stderr (masquée).
- Reload du mod : le moteur tue le helper, `register` le relance. `$.state` garde le dernier état, marqué `stale` jusqu'au premier message.
- Requêtes mod → helper : timeout 10 s, 120 s pour un upload, 10 min pour un slicing.
- Commandes imprimante : le helper attend l'accusé sur `report` avec le même `sequence_id` (5 s). Sans accusé : « envoyé, pas de confirmation de l'imprimante ».

## 6. Pipeline d'impression de bout en bout

```
modèle (STL / STEP / OBJ / 3MF)
  → 1. analyse       bambu_analyze : dimensions, volume, plates, --info du CLI
  → 2. config        Claude choisit machine / filament(s) / process selon l'intention et l'AMS chargé
  → 3. réglages      overrides sur liste blanche, chacun avec sa raison
  → 4. slicing       bambu_slice → <nom>.sliced.3mf dans le dossier du job
  → 5. revue         temps, grammes par filament, avertissements du slicer
  → 6. confirmation  $.ui.ask avec le récap complet
  → 7. impression    upload FTPS + project_file
  → 8. suivi         panneau + événements envoyés à Claude
```

### Slicing

- Exécutable : `userConfig.slicerPath`, sinon détection (`bambustudio`, `bambu-studio` dans le PATH, AppImage, Flatpak). Jamais fourni par Claude.
- Le helper construit l'argv : `--slice <plate>`, `--load-settings "machine.json;process.json"`, `--load-filaments "f1.json;f2.json"`, `--load-filament-ids "1,2"`, `--export-3mf`, `--outputdir`, `--pipe`. Claude ne passe que des valeurs structurées.
- Dossier de travail : `<cache>/bambu/jobs/<id>/`. Les presets du job (presets résolus + overrides) y sont écrits. Le fichier source et le dossier Bambu Studio ne sont jamais modifiés. Purge des jobs de plus de 7 jours.
- Timeout 10 min. Progression via `--pipe`, affichée dans le panneau.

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
| Températures | `nozzle_temperature`, `hot_plate_temp` (et variantes de plaque), dans la plage `nozzle_temperature_range_low/high` du preset filament |

Clé hors liste : refus. Les noms exacts sont à confirmer contre les presets réels pendant M5.

### Vérifications avant impression (affichées dans la confirmation)

- Imprimante en `IDLE` ou `FINISH`, connexion `online`.
- Chaque filament requis a un slot compatible (type identique, couleur proche) ; sinon avertissement explicite par filament.
- Plate choisie existe et est slicée.
- Températures dans les bornes : buse ≤ 300 °C, plateau ≤ 110 °C, et dans la plage du preset filament.
- Résumé : fichier, plate, presets, diff des overrides avec raisons, temps estimé, grammes par filament ↔ slot.

Upload FTPS en échec : aucune commande MQTT envoyée. Après `project_file`, si `gcode_state` ne passe pas à `PREPARE`/`RUNNING` en 60 s : avertissement.

### Suivi

Le mod injecte un message dans la session sur :

- première couche terminée ;
- `print_error` ou nouveau code HMS ;
- `PAUSE` non demandée ;
- `FINISH` ou `FAILED` ;
- perte de connexion pendant une impression.

Claude peut diagnostiquer avec les outils de lecture. Toute action qu'il propose passe par la confirmation : il ne réagit jamais seul.

## 7. Sécurité et confirmations

### Qui confirme quoi

| Source | Action | Confirmation |
|---|---|---|
| Outil appelé par Claude | lecture (`status`, `ams`, `presets`, `inspect`, `analyze`) | non |
| Outil appelé par Claude | `bambu_slice` (n'écrit que dans le dossier du job) | non |
| Outil appelé par Claude | toute action imprimante | **toujours** |
| Commande tapée / bouton du panneau | `pause`, `resume` | non |
| Commande tapée / bouton du panneau | `print`, `stop`, `temp` | **oui**, avec récap |

- La confirmation est dans le handler de l'outil (`$.ui.ask`), pas dans un hook externe : rien ne peut la contourner.
- `$.ui.ask` rejeté, annulé ou sans personne pour répondre (`-p`) : refus, rien n'est envoyé. Claude reçoit « refusé par l'utilisateur, rien n'a été envoyé ».
- Les boutons du panneau sont des gestes de l'utilisateur (`onPress`, hors de portée du modèle).

### Secrets

- `accessCode` et `serial` : champs `userConfig` sensibles (credential store, `/plugin configure bambu`).
- Transmis au helper par environnement uniquement. Jamais dans l'argv, `$.state`, les logs, les samples, le panneau (serial tronqué à 4 caractères).
- `redact` côté helper sur toute sortie ; test qui grep stdout/stderr/samples pour les deux valeurs.

### Réseau et fichiers

- LAN uniquement. Rien n'écoute sur la machine locale.
- TLS : CA Bambu embarquée + vérification CN = serial. Pas de `InsecureSkipVerify`. Si un firmware casse ce schéma, le documenter dans `docs/` avant toute alternative.
- 3MF téléchargés (MakerWorld...) : non fiables. Extraits dans le dossier du job, jamais exécutés, taille et nombre d'entrées du zip bornés (zip bomb), chemins normalisés (zip slip).
- Binaire du helper : sha256 épinglé dans le source du mod, vérifié à chaque démarrage.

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
│ AMS 1 · 4 slots             💧23% · 28°  │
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
- Pastille `■` : couleur du slot (RRGGBBAA → hex). Slot actif `▶`. Reste inconnu `?`.
- Erreur : carte `error` avec code et libellé si connu.
- Hors ligne / stale : dernier état grisé, « hors ligne depuis 3 min ».
- Pendant un slicing ou un upload : barre de progression dans une carte dédiée.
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
| `print <fichier.3mf> [plate]` | récap + confirmation |
| `pause` / `resume` | direct |
| `stop` | récap + confirmation |
| `temp buse\|plateau <°C>` | bornes + confirmation |
| `panel` | rouvre le panneau |

### Outils pour Claude

| Outil | Type |
|---|---|
| `bambu_status`, `bambu_ams`, `bambu_presets`, `bambu_preset_detail`, `bambu_inspect_3mf`, `bambu_analyze` | lecture |
| `bambu_slice` | écrit dans le dossier du job, sans confirmation |
| `bambu_print`, `bambu_pause`, `bambu_resume`, `bambu_stop`, `bambu_set_temp`, `bambu_set_ams_slot` | action, confirmation obligatoire |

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

Dossiers Bambu Studio par défaut : `~/.config/BambuStudio/` (Linux), `~/Library/Application Support/BambuStudio/` (macOS), `%APPDATA%\BambuStudio\` (Windows). Presets utilisateur dans `user/<id>/{machine,filament,process}/`, profils fournis dans `system/`.

## 9. Jalons

| Jalon | Contenu | Critère d'acceptation |
|---|---|---|
| M0 maquette | mod complet côté UI (panneau, status line, `/bambu`, outils lecture) avec un faux helper qui rejoue des états | le panneau suit les états rejoués (impression, pause, erreur, hors ligne) sans reload ; `claude plugin validate`, `tsc`, `claude plugin test` passent |
| M1 lecture MQTT | helper : TLS, `pushall`, merge, normalisation, backoff, `capture` | Wi-Fi de l'imprimante coupé puis rétabli : `reconnecting`/`offline` puis `online` seul ; sample réel dans `docs/samples/` ; aucun secret en sortie (test grep) |
| M2 distribution | GoReleaser, sha256 épinglés, bootstrap, `helperPath` | install propre sur machine vierge ; asset altéré = refus sans exécution |
| M3 presets | scan, `inherits`, filtre | 3 presets user hérités : valeurs effectives identiques à Bambu Studio |
| M4 inspection 3MF | plates, objets, filaments, match AMS | 3MF 2 filaments avec un seul slot compatible : avertissement clair |
| M5 slicing | `bambu_analyze`, `bambu_slice`, liste blanche, dossier de job, progression | STL + intention → 3MF slicé avec temps et grammes ; override hors liste refusé ; source et dossier Bambu Studio intacts (hash) |
| M6 actions gardées | FTPS, `project_file`, pause/resume/stop, températures, slot AMS, confirmations | appel d'écriture sans oui bloqué ; annulation = rien envoyé (log MQTT) ; impression test d'une minute sous surveillance |
| M7 suivi | événements injectés, carte d'erreur HMS | STL → une seule confirmation → `FINISH`, Claude reçoit « première couche OK » puis « terminé » |

M0 à M2 donnent un mod utile en lecture seule et publiable. M5 peut avancer en parallèle de M3/M4.

## 10. Tests

- Go : tests unitaires par package. Golden files de normalisation construits depuis les samples réels. Broker MQTT en mémoire (mochi-mqtt) pour reconnexion et `sequence_id`. Faux serveur FTPS. Fixtures 3MF, dont zip slip et zip bomb.
- Mod : `claude plugin test` avec le faux helper. Chemins de confirmation couverts : oui, non, rejet, personne pour répondre.
- Réel : M1, M6 et M7 seulement, sur l'imprimante, quelqu'un présent.

## 11. Points à vérifier pendant l'implémentation

- Format exact de `pushall` et de `project_file` sur le firmware P1S actuel.
- CN du certificat de l'imprimante et chaîne CA sur P1 vs X1.
- `--load-settings` accepte-t-il des presets `user/` tels quels ou faut-il les aplatir (héritage résolu) avant ?
- Mapping AMS dans le 3MF de sortie du CLI (`ams_mapping` attendu par `project_file`).
- `$.fs` : dossier de cache inscriptible pour le binaire et les jobs, permission d'exécution du binaire téléchargé.
- Mécanisme d'injection d'un message dans la session pour le suivi (M7) : vérifier l'API exacte dans les types du moteur.

## 12. Références

- OpenBambuAPI, protocole MQTT : https://github.com/Doridian/OpenBambuAPI (`mqtt.md`)
- bambu-printer-manager, référence MQTT et dictionnaire de données : https://synman.github.io/bambu-printer-manager/mqtt-protocol-reference
- bambulab (client Rust, connexion et topics) : https://docs.rs/crate/bambulab/latest
- bambulan (Go, 3MF et AMS) : https://pkg.go.dev/github.com/gonzalop/bambulan
- mcp-3D-printer-server (écarté, utile pour comparer) : https://github.com/DMontgomery40/mcp-3D-printer-server
- Structure JSON de l'AMS : https://community.home-assistant.io/t/bambu-lab-x1-x1c-mqtt/489510

Sources communautaires, le protocole bouge avec les firmwares : toujours confirmer sur des données réelles.
