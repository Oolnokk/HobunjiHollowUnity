window.SCRATCHBONES_CONFIG = {
  // WebSocket relay URL for online multiplayer.
  // Set this to your ngrok (or other public) address when running remotely,
  // or remove / comment it out to fall back to ws://localhost:8080 for local dev.
  // Example: wsUrl: 'wss://mustang-walk-schematic.ngrok-free.dev',
  wsUrl: 'wss://mustang-walk-schematic.ngrok-free.dev',


  // Global clothing color tuning offsets.
  clothingHueOffset: 29,
  clothingSatOffset: 0,
  clothingLightOffset: 0,

  game: {
    tothalShiftIntervalDays: 24, // Exact game-day recurrence; CalendarSystem chooses a festival-free phase or warns and uses its safe fallback. Reload after editing.
    wildlifeStreaming: { // Data-tracked den/herd actors keep identity and AI; only nearby ones allocate a native-resolution rig.
      wakeRadiusTiles: 14,
      releaseRadiusTiles: 18,
      combatReleaseRadiusTiles: 32, // Fighting animals stay visible out to here, then go back to data (hysteresis 4 tiles).
      releaseDelaySeconds: 2,
      promotionsPerFrame: 1,
    },
    "socialRelationships": {
      "porakanekiBarter": {
        "mediumFavor": 4,
        "largeFavor": 10,
        "uniqueFavor": 10,
        "animalChance": 0.35,
        "uniqueChance": 0.20,
        // Add itemKey or trinketId entries here to extend the high-favor return pool.
        "uniqueRewards": [{ "trinketId": "engravedWhistle", "minFavor": 10 }, { "itemKey": "tnakatong", "minFavor": 10, "tribeId": "porakaneki" }]
      }
    },
    // Shared presentation settings for the Character Studio avatar editor.
    // Body-color ranges themselves remain species data under config/species.
    "avatarEditor": {
      "bodyColorSwatchColumns": 7,
      "bodyColorSwatchRows": 4
    },
    "creatureGenetics": {
      "defaultPatternChance": 0.3333333333333333,
      "patternChances": { "grehlr": { "mitts": 0.08 } },
      // Base/pattern colors flow from makeDefaultGenotype through breeding and
      // CreatureGeneticsRender. Drenkirra deliberately use an equally weighted
      // bright, full-hue parrot palette rather than the default earthy coats.
      "palettes": {
        "default": [
          {id:'soot-brown',name:'Soot Brown',hex:'#5b4c43',weight:4},{id:'charcoal',name:'Charcoal',hex:'#55585c',weight:4},
          {id:'blue-grey',name:'Blue Grey',hex:'#596879',weight:4},{id:'ash',name:'Ash',hex:'#6d7068',weight:4},
          {id:'dove',name:'Dove Grey',hex:'#756f78',weight:4},{id:'warm-grey',name:'Warm Grey',hex:'#74685f',weight:4},
          {id:'olive-grey',name:'Olive Grey',hex:'#6d7058',weight:4},{id:'pale-cream',name:'Pale Cream',hex:'#c8b991',weight:4},
          {id:'cream',name:'Cream',hex:'#c7aa77',weight:4},{id:'champagne',name:'Champagne',hex:'#b99a72',weight:4},
          {id:'biscuit',name:'Biscuit',hex:'#bd9463',weight:4},{id:'sand',name:'Sand',hex:'#b28754',weight:4},
          {id:'buff',name:'Buff',hex:'#b77c49',weight:2},{id:'honey',name:'Honey',hex:'#b97832',weight:2},
          {id:'golden',name:'Golden',hex:'#ae8430',weight:2},{id:'fawn',name:'Fawn',hex:'#a47650',weight:4},
          {id:'taupe',name:'Taupe',hex:'#806a5b',weight:4},{id:'mushroom',name:'Mushroom',hex:'#77635b',weight:4},
          {id:'sable',name:'Sable',hex:'#714c37',weight:4},{id:'seal-brown',name:'Seal Brown',hex:'#5e493c',weight:4},
          {id:'chocolate',name:'Chocolate',hex:'#6a412e',weight:4},{id:'liver',name:'Liver',hex:'#65403d',weight:4},
          {id:'chestnut',name:'Chestnut',hex:'#894e31',weight:1},{id:'mahogany',name:'Mahogany',hex:'#784337',weight:4},
          {id:'cinnamon',name:'Cinnamon',hex:'#a45b37',weight:2},{id:'russet',name:'Russet',hex:'#994b30',weight:1},
          {id:'auburn',name:'Auburn',hex:'#874438',weight:1},{id:'copper',name:'Copper',hex:'#a85e3a',weight:2},
          {id:'fox-red',name:'Fox Red',hex:'#b15d30',weight:1},{id:'rosy-beige',name:'Rosy Beige',hex:'#997267',weight:4},
          {id:'lilac-grey',name:'Lilac Grey',hex:'#746775',weight:4},{id:'black-brown',name:'Black-Brown',hex:'#4f3f36',weight:4},
          {id:'black',name:'Black',hex:'#29262a',weight:1},
        ],
        // Small forest/mire hunters: deep, muted yellow, green and blue marsh pigments lead,
        // while brown/grey coats remain possible. Weights feed wild nests, fertile eggs and breeding.
        "pingdort": [
          {id:'soot-brown',name:'Soot Brown',hex:'#5b4c43',weight:5},{id:'ash',name:'Ash',hex:'#6d7068',weight:4},
          {id:'warm-grey',name:'Warm Grey',hex:'#74685f',weight:4},{id:'mushroom',name:'Mushroom',hex:'#77635b',weight:4},
          {id:'fawn',name:'Fawn',hex:'#a47650',weight:4},{id:'sand',name:'Sand',hex:'#b28754',weight:4},
          {id:'sable',name:'Sable',hex:'#714c37',weight:4},{id:'chocolate',name:'Chocolate',hex:'#6a412e',weight:3},
          {id:'cream',name:'Cream',hex:'#c7aa77',weight:2},{id:'russet',name:'Russet',hex:'#994b30',weight:1},
          {id:'olive-grey',name:'Olive Grey',hex:'#6d7058',weight:4},{id:'moss',name:'Moss Green',hex:'#485543',weight:8},
          {id:'sage',name:'Sage Green',hex:'#859578',weight:5},{id:'fern',name:'Fern Green',hex:'#55744e',weight:6},
          {id:'lichen',name:'Lichen Green',hex:'#a3a77e',weight:4},{id:'deep-pine',name:'Deep Pine',hex:'#354b3f',weight:1},
          {id:'blue-moss',name:'Blue Moss',hex:'#4a5d61',weight:8},
          {id:'bog-olive',name:'Bog Olive',hex:'#687149',weight:8},
          // More marsh pigments: three muted yellow, three green and three blue/teal options;
          // weight 6 keeps each common while the three established reference coats retain weight 8.
          {id:'peat-mustard',name:'Peat Mustard',hex:'#786947',weight:6},
          {id:'reed-yellow',name:'Reed Yellow',hex:'#7b8155',weight:6},
          {id:'silt-ochre',name:'Silt Ochre',hex:'#5b6546',weight:6},
          {id:'dusk-moss',name:'Dusk Moss',hex:'#344d43',weight:6},
          {id:'kelp-green',name:'Kelp Green',hex:'#4e6958',weight:6},
          {id:'marsh-sage',name:'Marsh Sage',hex:'#66745d',weight:6},
          {id:'slatewater-blue',name:'Slatewater Blue',hex:'#495769',weight:6},
          {id:'rainpool-blue',name:'Rainpool Blue',hex:'#4d606b',weight:6},
          {id:'fen-teal',name:'Fen Teal',hex:'#426061',weight:6},
          // Six deeper alternatives: two murky yellows, two moss greens and two blue/teals.
          // These retain the full older palette and roll at weight 4 each for dark-coat variety.
          {id:'shadow-mustard',name:'Shadow Mustard',hex:'#4a4735',weight:4},
          {id:'deep-reed',name:'Deep Reed',hex:'#414939',weight:4},
          {id:'night-moss',name:'Night Moss',hex:'#2d3d34',weight:4},
          {id:'black-kelp',name:'Black Kelp',hex:'#33443b',weight:4},
          {id:'blackwater-blue',name:'Blackwater Blue',hex:'#37414c',weight:4},
          {id:'deep-fen-teal',name:'Deep Fen Teal',hex:'#304344',weight:4},
        ],
        // Nelk favor pale and middle tones; the darkest coats remain inheritable, but uncommon.
        "nelk": [
          {id:'soot-brown',name:'Soot Brown',hex:'#5b4c43',weight:1},{id:'charcoal',name:'Charcoal',hex:'#55585c',weight:1},
          {id:'blue-grey',name:'Blue Grey',hex:'#596879',weight:6},{id:'ash',name:'Ash',hex:'#6d7068',weight:7},
          {id:'dove',name:'Dove Grey',hex:'#756f78',weight:7},{id:'warm-grey',name:'Warm Grey',hex:'#74685f',weight:7},
          {id:'olive-grey',name:'Olive Grey',hex:'#6d7058',weight:6},{id:'pale-cream',name:'Pale Cream',hex:'#c8b991',weight:10},
          {id:'cream',name:'Cream',hex:'#c7aa77',weight:10},{id:'champagne',name:'Champagne',hex:'#b99a72',weight:9},
          {id:'biscuit',name:'Biscuit',hex:'#bd9463',weight:9},{id:'sand',name:'Sand',hex:'#b28754',weight:8},
          {id:'buff',name:'Buff',hex:'#b77c49',weight:5},{id:'honey',name:'Honey',hex:'#b97832',weight:5},
          {id:'golden',name:'Golden',hex:'#ae8430',weight:5},{id:'fawn',name:'Fawn',hex:'#a47650',weight:7},
          {id:'taupe',name:'Taupe',hex:'#806a5b',weight:4},{id:'mushroom',name:'Mushroom',hex:'#77635b',weight:4},
          {id:'sable',name:'Sable',hex:'#714c37',weight:1},{id:'seal-brown',name:'Seal Brown',hex:'#5e493c',weight:1},
          {id:'chocolate',name:'Chocolate',hex:'#6a412e',weight:1},{id:'liver',name:'Liver',hex:'#65403d',weight:1},
          {id:'chestnut',name:'Chestnut',hex:'#894e31',weight:1},{id:'mahogany',name:'Mahogany',hex:'#784337',weight:1},
          {id:'cinnamon',name:'Cinnamon',hex:'#a45b37',weight:2},{id:'russet',name:'Russet',hex:'#994b30',weight:1},
          {id:'auburn',name:'Auburn',hex:'#874438',weight:1},{id:'copper',name:'Copper',hex:'#a85e3a',weight:2},
          {id:'fox-red',name:'Fox Red',hex:'#b15d30',weight:1},{id:'rosy-beige',name:'Rosy Beige',hex:'#997267',weight:6},
          {id:'lilac-grey',name:'Lilac Grey',hex:'#746775',weight:6},{id:'black-brown',name:'Black-Brown',hex:'#4f3f36',weight:1},
          {id:'black',name:'Black',hex:'#29262a',weight:1}
        ],
        "drenkirra": [
          {id:'scarlet',name:'Scarlet',hex:'#ef3340',weight:1},{id:'tangerine',name:'Tangerine',hex:'#ff7a18',weight:1},
          {id:'sun-yellow',name:'Sun Yellow',hex:'#ffd629',weight:1},{id:'lime',name:'Lime',hex:'#8bdc24',weight:1},
          {id:'parrot-green',name:'Parrot Green',hex:'#20c65a',weight:1},{id:'turquoise',name:'Turquoise',hex:'#19c7c1',weight:1},
          {id:'sky-blue',name:'Sky Blue',hex:'#2e9cff',weight:1},{id:'cobalt',name:'Cobalt',hex:'#3558e8',weight:1},
          {id:'violet',name:'Violet',hex:'#873de0',weight:1},{id:'magenta',name:'Magenta',hex:'#e638a7',weight:1},
          {id:'coral',name:'Coral',hex:'#ff6675',weight:1},{id:'orchid',name:'Orchid',hex:'#c965e8',weight:1},
        ]
      }
    },
    // Wildlife reproduction and farm-livestock data. Den mothers are
    // selected only from species actually native to the den's exterior zone.
    "wildlife": {
      // World-space widths consumed by CREATURE_DB; kept separate from farm
      // display widths so either context can be tuned without code changes.
      "creatureModelWidths": { "drenkirra": 0.82, "drenkirra-den-mother": 1.16 },
      "denMothers": {
        "gar-wolf": { "creatureKey": "gar-wolf-den-mother", "nestItemKey": "garWolfBaby" },
        "uumkaoii-wild": { "creatureKey": "uumkaoii-wild-den-mother", "nestItemKey": "uumkaoiiEgg" },
        "grehlr": { "creatureKey": "grehlr-den-mother", "nestItemKey": "grehlrBaby" },
        "drenkirra": { "creatureKey": "drenkirra-den-mother", "nestItemKey": "fertileDrenkirraEgg" },
        "nelk": { "creatureKey": "nelk", "nestItemKey": "nelkBaby", "liveBirth": true }, // Nest contents are already-hatched babies; adult Nelk still lay eggs.
        "nazgraku": { "creatureKey": "nazgraku", "nestItemKey": "nazgrakuBaby", "liveBirth": true } // Already-hatched nest contents; ordinary farm eggs remain food.
      },
      "nestClutch": { "min": 1, "max": 3 }
    },
    "livestock": {
      "itemKinds": {
        "voorgAssBaby": "voorg-ass",
        "uumkaoiiCrate": "uumkaoii", "uumkaoiiEgg": "uumkaoii",
        "garWolfBaby": "gar-wolf", "dabinggiHoundEgg": "dabinggi-hound",
        "grehlrBaby": "grehlr", "fertileDrenkirraEgg": "drenkirra",
        "nelkCrate": "nelk", "nelkBaby": "nelk", "nazgrakuCrate": "nazgraku", "nazgrakuBaby": "nazgraku"
      },
      "animalWidths": { "gar-wolf": 1.9, "dabinggi-hound": 1.7, "grehlr": 2.2, "drenkirra": 0.82, "nelk": 0.89, "nazgraku": 1.21 },
      // Daytime roaming cycle: choose a genuinely distant station, travel
      // there without changing targets, then remain there before repeating.
      "wander": {
        "radiusTiles": 6,
        "minTravelTiles": 3,
        "waitMinSeconds": 10,
        "waitMaxSeconds": 15,
        // Constant walking speed between tiles. The next hop is chosen before
        // the animal settles on a tile, so a multi-tile trip reads as one walk.
        "moveTilesPerSecond": 1.6
      },
      // Diet classification, used by barn troughs to decide which fodder
      // (plantFodder/meatFodder) a housed animal will actually eat —
      // predator: meatFodder only, prey: plantFodder only, omnivore: either.
      // Species that are never barn animals: kind -> the Farm production building that houses them.
      "housing": { "honeyfuzzle": "honeyfuzzleHouse" },
      "diet": {
        "uumkaoii": "prey",
        "gar-wolf": "predator",
        "dabinggi-hound": "predator",
        "grehlr": "omnivore",
        "drenkirra": "prey",
        "nelk": "prey",
        "nazgraku": "prey",
        "honeyfuzzle": "prey"
      },
      "resources": {
        "uumkaoii": { "itemKey": "uumkaoiiEgg", "cooldownDays": 2 },
        "gar-wolf": { "itemKey": "garWolfMilk", "cooldownDays": 1, "verb": "Milk", "interactive": true },
        "dabinggi-hound": { "itemKey": "dabinggiHoundVenom", "cooldownDays": 1, "verb": "Milk", "interactive": true },
        "grehlr": { "itemKey": "grehlrStinkOil", "cooldownDays": 1, "verb": "Extract", "interactive": true },
        "drenkirra": { "itemKey": "drenkirraEgg", "cooldownDays": 1 },
        "nelk": { "itemKey": "nelkEggs", "cooldownDays": 1 },
        "nazgraku": { "itemKey": "nazgrakuEggs", "cooldownDays": 2 }
      },
      "additionalResources": {
        "nazgraku": [{ "itemKey": "nazgrakuMilk", "cooldownDays": 1, "verb": "Milk", "interactive": true }] // An independent dairy cycle alongside the existing egg resource.
      }
    },
    "debug": {
      "enabled": true,
      "includeConsoleDebug": true,
      "eventLogLimit": 400,
      "trace": {
        "gameplayFlow": true,
        "layerPromotion": false,
        "audio": true,
        "candlelight": false,
        "actions": true
      }
    },
    "inventory": {
      "clothingSprites": {
        "rugged_poncho": "assets/cosmetics/clothes/overwear/portrait/poncho1_mao_m.png",
        "rounded_pauldron": "assets/cosmetics/clothes/pauldrons/rounded_pauldron_m.png",
        "fine_poncho": "assets/cosmetics/clothes/overwear/portrait/poncho1_mao_m.png",
        "fine_bodywrap": "assets/cosmetics/clothes/overwear/portrait/tankanbodywrap_mao-ao.png",
        "fine_hood": "assets/cosmetics/clothes/hood/finehood-base_m.png",
        "simple_hood": "assets/cosmetics/clothes/hood/simplehood_tl_m.png",
        "fur_lined_hood": "assets/cosmetics/clothes/hood/simplehood_tl_m.png",
        "facewrap": "assets/cosmetics/clothes/hood/facewrap_m.png",
        "pants_basic": "assets/cosmetics/clothes/legs/pants_basic.png",
        "draped_pants": "assets/cosmetics/clothes/legs/pants_basic.png",
        "layered_skirt": "assets/cosmetics/clothes/legs/layered_skirt.png",
        "tankan_tunic": "assets/cosmetics/clothes/torso/portrait/tankantunic_mao-ao_m.png",
        "bandolier1": "assets/cosmetics/clothes/torso/portrait/bandolier1_mao-ao_m.png",
        "appearance::hat::basic_headband": "assets/cosmetics/clothes/hat/headband.png",
        "appearance::hat::leather_headband": "assets/cosmetics/clothes/hat/headband.png",
        "appearance::hat::riverlandskasa_wide": "assets/cosmetics/clothes/hat/riverlandskasa_wide-front.png",
        "appearance::hat::old_highlands_kasa": "assets/cosmetics/clothes/hat/oldhighlandskasa-front.png"
      }
    },
    "movement": {
      "perpRotDeadzoneDeg": 40,
      "toolEdgeOnDeadzoneDeg": 10,
      "creaturePerpRotDeadzoneDeg": 27.5,
      "perpCorrectiveDirectionPriority": ["movement", "headtrack", "lastMovement", "player"],
      "npc": {
        "speedTilesPerSecond": 1.25,
        "endpointPauseSeconds": 1.6,
        "arrivalRadiusTiles": 0.18,
        "interactionRadiusTiles": 2.0,
        "socialInteractionRadiusTiles": 6.0,
        "routeSnapRadiusTiles": 8,
        "beelineSampleStepTiles": 0.25
      }
    },
    "npcDialogue": {
      "text": {
        "maxCharsPerPage": 180,
        "emptyLine": "...",
        "typewriter": {
          "enabled": true,
          "msPerChar": 22,
          "syllablesPerSecond": 10,
          "punctuationPauseMs": 120,
          "whitespacePauseMs": 0
        }
      },
      "portrait": {
        "maxFps": 30,
        "yap": {
          "flashMs": 120,
          "spaceDelayMs": 60,
          "pauseDelayMs": 250
        }
      },
      "staging": {
        "cameraSideAngleDeg": 15,
        "maxCameraSideAngleDeg": 60,
        "playerClearanceTiles": 0.55,
        "cameraOrbitEaseRate": 7,
        "cameraFollowRate": 12,
        "moveSpeedTilesPerSecond": 4.25,
        "arrivalRadiusTiles": 0.08,
        "faceLerp": 0.28,
        "npcFacePlayerLerp": 0.28,
        "npcHeadMaxYawDeg": 45,
        "npcHeadMaxPitchDeg": 45
      }
    },
    "camera": {
      "defaultMode": "default",
      "dialogueMode": "npcDialogue",
      "modes": {
        "default": {
          "distanceTiles": 14,
          "angleFromGroundDeg": 32.73,
          "fovDeg": 42,
          "followLerp": 0.08,
          "targetYOffsetTiles": 0
        },
        "npcDialogue": {
          "distanceTiles": 4.67,
          "angleFromGroundDeg": 10.64,
          "fovDeg": 42,
          "followLerp": 0.18,
          "targetYOffsetTiles": 0.9,
          "alignToDialoguePortraitCenters": true,
          "portraitCenterMinDistanceTiles": 0.001,
          "maxUpwardPortraitPitchDeg": 0,
          "runtimeZoom": {
            "enabled": true,
            "initialPercent": 75,
            "minPercent": 0,
            "maxPercent": 100,
            "maxZoomFactor": 2.5,
            "wheelSensitivity": 0.0015,
            "pinchSensitivity": 1,
            "resetOnDialogueClose": false
          }
        },
        "fishing": {
          "distanceTiles": 3.2,
          "angleFromGroundDeg": 18,
          "azimuthDeg": 90,
          "fovDeg": 70,
          "followLerp": 0.15,
          "targetYOffsetTiles": 0,
          "ignoreGlobalZoom": true
        },
        "fishCatch": {
          "distanceTiles": 7,
          "angleFromGroundDeg": 13,
          "azimuthDeg": 0,
          "fovDeg": 42,
          "followLerp": 0.15,
          "targetYOffsetTiles": 0.9
        },
        "music": {
          "distanceTiles": 8.5,
          "angleFromGroundDeg": 20,
          "azimuthDeg": 28,
          "fovDeg": 42,
          "followLerp": 0.12,
          "targetYOffsetTiles": 0.55
        },
        "harvestInteraction": {
          "distanceTiles": 6,
          "angleFromGroundDeg": 16,
          "fovDeg": 42,
          "followLerp": 0.15,
          "targetYOffsetTiles": 0.55
        },
        "seated": {
          "distanceTiles": 4,
          "angleFromGroundDeg": 14,
          "fovDeg": 42,
          "followLerp": 0.18,
          "targetYOffsetTiles": 0,
          "freeRotate": true
        },
        "shoulderSurf": {
          "distanceTiles": 2.6,
          "angleFromGroundDeg": 9,
          "fovDeg": 55,
          "followLerp": 0.16,
          "targetYOffsetTiles": 0.62,
          "freeRotate": true
        }
      }
    },
    "desktopControls": {
      "tapWindowMs": 350,
      "cameraRotateDegPerPx": 0.15,
      "cameraRotateClampDeg": 45, // Retained for limited yaw in non-free camera modes; vertical pitch is handled independently.
      "wheelZoomStep": 0.05,
      "wheelZoomMin": 0.75,
      "wheelZoomMax": 2.5
    },
    "input": {
      "storageKey": "scratchbones.inputBindings.v1",
      "gamepadDeadzone": 0.24,
      "axisPressThreshold": 0.55,
      "controllerMoveResponse": 1.25,
      "controllerLookResponse": 1.45,
      "controllerLookDegPerSec": 190,
      "controllerLookVerticalScale": 0.8,
      "touchJoystick": {
        "radius": 56,
        "deadzone": 0.14,
        "response": 0.82
      },
      "targeting": {
        "orbitRadiusTiles": 0.62,
        "perspectivePointDistanceTiles": 160,
        "inputAimDeadzone": 0.08
      },
      "actions": [
        { "id": "interact", "label": "Interact", "desktop": null, "controller": "Button0" },
        { "id": "interactA", "label": "Interact A", "desktop": "KeyE", "controller": "Button2", "context": "world" },
        { "id": "interactB", "label": "Interact B", "desktop": "KeyR", "controller": "Button3", "context": "world" },
        { "id": "enterTravel", "label": "Enter / Travel", "desktop": "Space", "controller": "Button0", "context": "world" },
        { "id": "dodge", "label": "Dodge", "desktop": "ShiftLeft", "controller": "Button1" },
        { "id": "jump", "label": "Jump / Climb", "desktop": "Space", "controller": null },
        { "id": "action1", "label": "Tool/Item Action 1", "desktop": "Mouse0", "controller": "RightTrigger" },
        { "id": "action2", "label": "Tool/Item Action 2", "desktop": "Mouse2", "controller": "LeftTrigger" },
        { "id": "action3", "label": "Tool/Item Action 3", "desktop": "KeyF", "controller": "Button2" },
        { "id": "action4", "label": "Tool/Item Action 4", "desktop": "Enter", "controller": "Button3" },
        { "id": "action5", "label": "Tool/Item Action 5", "desktop": "Digit7", "controller": "Button12" },
        { "id": "action6", "label": "Tool/Item Action 6", "desktop": "Digit8", "controller": "Button9" },
        { "id": "action7", "label": "Tool/Item Action 7", "desktop": "Digit9", "controller": "Button14" },
        { "id": "action8", "label": "Tool/Item Action 8", "desktop": "Digit0", "controller": "Button15" },
        { "id": "swapTarget", "label": "Swap Target", "desktop": "KeyC", "controller": "Button5" },
        { "id": "crouch", "label": "Crouch / Stand", "desktop": "KeyX", "controller": "Button10" },
        { "id": "toggleMount", "label": "Call/Dismiss Mount", "desktop": "KeyV", "controller": "Button13" },
        { "id": "perceptionMode", "label": "Perception Mode", "desktop": "KeyB", "controller": "Button14" },
        { "id": "weaponSwitch", "label": "Swap Melee / Ranged", "desktop": "KeyR", "controller": "Button3" },
        { "id": "utilityMenu", "label": "Stow Weapon (tap) / Utility Menu (hold)", "desktop": "KeyC", "controller": null },
        { "id": "toolSelect", "label": "Tool / Item Select", "desktop": "KeyE", "controller": "Button4" },
        { "id": "combatInput", "label": "Battle Tactic / Flask", "desktop": "KeyQ", "controller": "Button5" },
        { "id": "itemPrev", "label": "Previous Item", "desktop": "Comma", "controller": null },
        { "id": "itemNext", "label": "Next Item", "desktop": "Period", "controller": null },
        { "id": "toolPrev", "label": "Previous Tool", "desktop": "BracketLeft", "controller": null },
        { "id": "toolNext", "label": "Next Tool", "desktop": "BracketRight", "controller": null },
        { "id": "tool1", "label": "Tool 1: Shovel", "desktop": "Digit1", "controller": null },
        { "id": "tool2", "label": "Tool 2: Hoe", "desktop": "Digit2", "controller": null },
        { "id": "tool4", "label": "Tool 4: Axe", "desktop": "Digit4", "controller": null },
        { "id": "tool5", "label": "Tool 5: Pick", "desktop": "Digit5", "controller": null },
        { "id": "tool6", "label": "Tool 6: Harpoon", "desktop": "Digit6", "controller": null }
      ],
      "modeShifts": [

      ]
    },
    "combat": {
      "autoTargetRangeTiles": 5.5,
      // 'cut' is the base every weapon-tool ability (combo, flurry, charged
      // breaker, counter shield) scales its own damageMul off of (see
      // combat-combo.js) — tuned down from 14/24 so a starting Native Copper
      // tool's 3-hit combo, even with every mastery level chosen, doesn't
      // one-combo a Gar-wolf (38 HP): a fresh copper combo lands ~21 total,
      // a fully-mastered copper combo ~25, leaving room for metal tier
      // (0.90-1.20x) and mastery (+15-25%) to matter without early trash
      // mobs evaporating in one combo — and leaving headroom under the
      // player's ceiling for tougher threats to come later underground.
      "weaponAbilities": {
        "cut": { "damage": 6, "halfConeDeg": 18, "rangeTiles": 2.0, "staminaCost": 12, "knockbackPxS": 360, "trailHalfWidthTiles": 0.38, "trailFarTiles": 2.0, "trailMaxAgeSeconds": 0.24 },
        "slash": { "damage": 10, "halfConeDeg": 62, "rangeTiles": 2.4, "staminaCost": 20, "knockbackPxS": 520, "trailHalfWidthTiles": 1.35, "trailFarTiles": 2.4, "trailMaxAgeSeconds": 0.34 }
      },
      "weaponTrailLimit": 5,
      "resourceSystem": {
        "quietSeconds": 3,
        "staminaRegenPerSec": 14,
        "healthRegenPerSec": 1.2,
        "afflictionRecoveryPerSec": 3.6,
        "bleedTickPerSec": 5,
        "burnTickPerSec": 18,
        "poisonTickPerSec": 1.8,
        "exhaustionRegenPerSec": 24,
        "pukeChancePerSec": 0.16,
        "footingMax": 100,
        "footingRegenPerSec": 6,
        "proneRecoveryDelayS": 1
      },
      // Every landed, non-lethal hit causes a full interrupt and stagger.
      // The lockout is normally only baseDurationSeconds, then approaches
      // maxDurationSeconds as remaining Footing approaches
      // maxDurationAtFootingFraction (1 Footing on the default 100-point
      // resource). See game.js's applyHitStagger. Impact clips are retimed to
      // this gameplay duration rather than making differently authored
      // directions stun for different lengths. Standing light shoves also
      // finish within the new short recovery budget (game.js).
      "knockbackCollision": {
        // These values are authored before the global Footing-damage bridge doubles spendFooting().
        // Health/status payloads are reduced in the same pass so collision remains a follow-up payoff,
        // not a larger attack layered on top of the hit that caused the knockback.
        "fallback": { "footing": 6 },
        "stone": { "health": 4, "footing": 10, "shatteredStamina": 5, "bruisedHealth": 4 },
        "body": { "health": 4, "footing": 7, "bruisedHealth": 4 }, // Living-body impact per untraveled tile; same shared resolver as terrain.
        "wood": { "footing": 7, "bleedingHealth": 4, "woundedStamina": 4 },
        "bladed": { "health": 10, "bleedingHealth": 11, "woundedStamina": 7 },
        "fire": { "burningHealth": 9 },
        "burningDodgeRecovery": 12
      },
      "stagger": {
        "baseDurationSeconds": 0.025,
        "maxDurationSeconds": 0.075,
        "maxDurationAtFootingFraction": 0.01,
        "visualMinDurationSeconds": 0.075,
        "footingLossPerDamage": 1.6,
        "damageTypeMultipliers": {
          // Sharp retains its direct-Health edge. Blunt deals 75% of base Health
          // damage, with 125% Footing and knockback for tactical displacement.
          "sharp": {
            "healthDamage": 1.10,
            "footingDamage": 0.80,
            "knockback": 1.00
          },
          "blunt": {
            "healthDamage": 0.75,
            "footingDamage": 1.25,
            "knockback": 1.25
          }
        }
      },
      "combatConeReticle": {
        "enabled": true,
        "color": "#ffffff",
        "alpha": 0.11,
        "lineWidth": 2,
        "lineDash": [8, 7]
      },
      "cuttableTargetGlow": {
        "enabled": true,
        "color": "#ff2a1f",
        "alpha": 0.42
      }
    },
    "gameplayShortcuts": {
      "focusChat": {
        "enabled": true,
        "key": "Enter",
        "selectExistingText": true
      }
    },
    "mobileControls": {
      "npcDialogueButton": {
        "icon": "💬",
        "label": "Talk",
        "action": "npc_dialogue",
        "style": "primary",
        "noTargetMessage": "No one nearby to talk to."
      },
      "smithyButton": {
        "icon": "🔨",
        "label": "Smithy",
        "action": "open_smithy",
        "style": "primary",
        "npcIds": ["kzubug", "sloomi"],
        "areaId": "map_i_smithy",
        "noTargetMessage": "Find Kzubug or Sloomi inside the Bronzeworks to use the smithy."
      },
      "generalStoreButton": {
        "icon": "🛒",
        "label": "Shop",
        "action": "open_general_store",
        "style": "primary",
        "npcIds": ["furunji_funji", "foroji_funji"],
        "stationLabels": ["Sitting at Counter", "Checking Shelves"],
        "noTargetMessage": "Find Foroji or Furunji at the general store counter or shelves to shop.",
        "shopGreeting": "What can I do for you?",
        "buyChoiceLabel": "Buy",
        "chatChoiceLabel": "Chat"
      },
      "carpenterButton": {
        "icon": "🪚",
        "label": "Carpenter",
        "action": "open_carpenter_shop",
        "style": "primary",
        "npcIds": ["dzibim_khibu"],
        "stationLabels": ["Carpentry Work"],
        "noTargetMessage": "Find Dzibim at the carpenter's counter to buy barn plans.",
        "shopGreeting": "Looking to build something?",
        "buyChoiceLabel": "Buy",
        "chatChoiceLabel": "Chat"
      },
      "actionArch": {
        "radiusClamp": { "minPx": 200, "vmin": 36, "maxPx": 260 },
        "cssVar": "--scratchbones-action-arch-radius"
      },
      "outerArch": {
        "radiusClamp": { "minPx": 300, "vmin": 54, "maxPx": 390 },
        "cssVar": "--scratchbones-outer-arch-radius"
      },
      "safeMarginPx": 18
    },
    "chat": {
      "messageMaxLength": 180,
      "inputFocusFontSizePx": 16,
      "blurInputOnSubmit": true,
      "resetMobileZoomOnSubmit": true,
      "mobileZoomResetDelayMs": 60,
      "mobileZoomResetViewportContent": "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover",
      "messageBubbleSpawnAfterZoomResetMs": 0,
      "messageAnimationSpawnAfterZoomResetMs": 0,
      "laughPhrases": ["lol", "ha", "haha", "hahaha"],
      "cussWords": ["damn", "hell", "ass", "arse", "crap", "shit", "fuck", "bitch", "bastard", "piss", "cunt", "cock", "dick", "pussy", "bollocks", "shite"],
      "bubbleMaxLength": 36,
      "bubbleDurationMs": 5000,
      "bubbleOverlayZIndex": 10030
    },
    "deck": {
      "rankCount": 10,
      "copiesPerRank": 4,
      "handSize": 10,
      "wildCount": 10,
      "playerCount": 4,
      "humanNames": [
        "You"
      ]
    },

    "lobby": {
      "modes": [
        { "id": "pvpve", "label": "PvPvE", "desc": "Online: 1+ Human + AI fill", "humanRange": null },
        { "id": "pve", "label": "PvE", "desc": "Offline vs AI", "humanRange": null },
        { "id": "pvp", "label": "PvP", "desc": "Online: All Human players", "humanRange": [2, 4] }
      ]
    },

    "appearanceEditor": {
      "shopCatalog": [
        { "id": "facewrap", "label": "Facewrap", "price": 60, "category": "hood", "description": "A close-wrapped hood that conceals the lower face.", "material": "cloth" }
      ],
      "availability": {
        "tletingan": {
          "genders": ["male", "female"],
          "randomizableGenders": ["male", "female"]
        }
      },
      "species": {
        "tletingan": {
          "female": {
            "slots": [
              { "slot": "hairFront", "label": "Front Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Tletingan_F::tl_forwardtuft_short", "label": "Forward Tuft (Short)" },
                { "id": "appearance::Tletingan_F::tl_forwardtuft_long", "label": "Forward Tuft (Long)" }
              ]},
              { "slot": "hairBack", "label": "Back Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Tletingan_F::tl_longponytail", "label": "Long Ponytail" },
                { "id": "appearance::Tletingan_F::tl_splayedknot", "label": "Splayed Knot" }
              ]},
              { "slot": "hairSide", "label": "Side Hair (R)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Tletingan_F::tl_shoulder_drape", "label": "Shoulder Drape" },
                { "id": "appearance::Tletingan_F::tl_braid-R", "label": "Braid (Right)" },
                { "id": "appearance::Tletingan_F::tl_braidcluster-R", "label": "Braid Cluster (Right)" }
              ]},
              { "slot": "hairSideL", "label": "Side Hair (L)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Tletingan_F::tl_braid-L", "label": "Braid (Left)" }
              ]}
            ]
          }
        },
        "engh-sho": {
          "label": "Engh-sho",
          "genders": ["male", "female"],
          "swatchBase": "#7dc89a",
          "male": {
            "slots": [
              { "slot": "hairFront", "label": "Front Hair", "options": [
                { "id": null, "label": "Default" },
                { "id": "appearance::Mao-ao_M::mao-ao_tuft", "label": "Tuft" },
                { "id": "appearance::Mao-ao_M::mao-ao_forwardtuft_short", "label": "Forward Tuft (Short)" },
                { "id": "appearance::Mao-ao_M::mao-ao_forwardtuft_long", "label": "Forward Tuft (Long)" }
              ]},
              { "slot": "hairBack", "label": "Back Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_M::mao-ao_splayedknot_medium", "label": "Splayed Knot" },
                { "id": "appearance::Mao-ao_M::mao-ao_long_ponytail", "label": "Long Ponytail" }
              ]},
              { "slot": "hairSide", "label": "Side Hair (R)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_M::mao-ao_shoulder_length_drape", "label": "Shoulder Drape" },
                { "id": "appearance::Mao-ao_M::mao-ao_braid-R", "label": "Braid (Right)" },
                { "id": "appearance::Mao-ao_M::mao-ao_braidcluster-R", "label": "Braid Cluster (Right)" }
              ]},
              { "slot": "hairSideL", "label": "Side Hair (L)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_M::mao-ao_braid-L", "label": "Braid (Left)" }
              ]},
              { "slot": "eyes", "label": "Eyes", "options": [
                { "id": "appearance::Engh-sho_M::engh_snowgoggles", "label": "Snow Goggles" }
              ]},
              { "slot": "facialHair", "label": "Facial Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_M::mao-ao_wildbeard", "label": "Wild Beard" },
                { "id": "appearance::Mao-ao_M::mao-ao_grandbeard", "label": "Grand Beard" }
              ]}
            ],
            "colorOptions": [
              { "label": "Earth",   "h": -70,  "s": -0.80, "v": -0.55 },
              { "label": "Olive",   "h": -40,  "s": -0.70, "v": -0.45 },
              { "label": "Sage",    "h":   0,  "s": -0.70, "v": -0.30 },
              { "label": "Seafoam", "h":  30,  "s": -0.60, "v": -0.15 },
              { "label": "Ash",     "h":  10,  "s": -0.90, "v":  0.25 },
              { "label": "Onyx",    "h":   0,  "s": -0.90, "v": -0.85 },
              { "label": "Brown",   "h": -113, "s": -0.45, "v": -0.45 },
              { "label": "Rust",    "h": -143, "s": -0.40, "v": -0.40 },
              { "label": "Amber",   "h": -113, "s": -0.35, "v": -0.25 },
              { "label": "Ochre",   "h":  -83, "s": -0.45, "v": -0.20 },
              { "label": "Lichen",  "h":  -23, "s": -0.55, "v": -0.25 },
              { "label": "Slate",   "h":   77, "s": -0.75, "v": -0.20 }
            ]
          },
          "female": {
            "slots": [
              { "slot": "hairFront", "label": "Front Hair", "options": [
                { "id": null, "label": "Default" },
                { "id": "appearance::Mao-ao_F::mao-ao_tuft", "label": "Tuft" },
                { "id": "appearance::Mao-ao_F::mao-ao_forwardtuft_short", "label": "Forward Tuft (Short)" },
                { "id": "appearance::Mao-ao_F::mao-ao_forwardtuft_long", "label": "Forward Tuft (Long)" }
              ]},
              { "slot": "hairBack", "label": "Back Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_F::mao-ao_splayedknot_medium", "label": "Splayed Knot" },
                { "id": "appearance::Mao-ao_F::mao-ao_long_ponytail", "label": "Long Ponytail" }
              ]},
              { "slot": "hairSide", "label": "Side Hair (R)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_F::mao-ao_shoulder_length_drape", "label": "Shoulder Drape" },
                { "id": "appearance::Mao-ao_F::mao-ao_braid-R", "label": "Braid (Right)" },
                { "id": "appearance::Mao-ao_F::mao-ao_braidcluster-R", "label": "Braid Cluster (Right)" }
              ]},
              { "slot": "hairSideL", "label": "Side Hair (L)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_F::mao-ao_braid-L", "label": "Braid (Left)" }
              ]},
              { "slot": "eyes", "label": "Eyes", "options": [
                { "id": "appearance::Engh-sho_F::engh_snowgoggles", "label": "Snow Goggles" }
              ]}
            ],
            "colorOptions": [
              { "label": "Earth",   "h": -70,  "s": -0.80, "v": -0.55 },
              { "label": "Olive",   "h": -40,  "s": -0.70, "v": -0.45 },
              { "label": "Sage",    "h":   0,  "s": -0.70, "v": -0.30 },
              { "label": "Seafoam", "h":  30,  "s": -0.60, "v": -0.15 },
              { "label": "Ash",     "h":  10,  "s": -0.90, "v":  0.25 },
              { "label": "Onyx",    "h":   0,  "s": -0.90, "v": -0.85 },
              { "label": "Brown",   "h": -113, "s": -0.45, "v": -0.45 },
              { "label": "Rust",    "h": -143, "s": -0.40, "v": -0.40 },
              { "label": "Amber",   "h": -113, "s": -0.35, "v": -0.25 },
              { "label": "Ochre",   "h":  -83, "s": -0.45, "v": -0.20 },
              { "label": "Lichen",  "h":  -23, "s": -0.55, "v": -0.25 },
              { "label": "Slate",   "h":   77, "s": -0.75, "v": -0.20 }
            ]
          }
        },
        "mashtzarr": {
          "label": "Mashtzarr",
          "genders": ["male", "female"],
          "bodyTintMode": "shadeFill",
          "male": {
            "slots": [
              { "slot": "hairFront", "label": "Front Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_M::mao-ao_tuft", "label": "Tuft" },
                { "id": "appearance::Mao-ao_M::mao-ao_forwardtuft_short", "label": "Forward Tuft (Short)" },
                { "id": "appearance::Mao-ao_M::mao-ao_forwardtuft_long", "label": "Forward Tuft (Long)" }
              ]},
              { "slot": "hairBack", "label": "Back Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_M::mao-ao_splayedknot_medium", "label": "Splayed Knot" },
                { "id": "appearance::Mao-ao_M::mao-ao_long_ponytail", "label": "Long Ponytail" }
              ]},
              { "slot": "hairSide", "label": "Side Hair (R)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_M::mao-ao_shoulder_length_drape", "label": "Shoulder Drape" },
                { "id": "appearance::Mao-ao_M::mao-ao_braid-R", "label": "Braid (Right)" },
                { "id": "appearance::Mao-ao_M::mao-ao_braidcluster-R", "label": "Braid Cluster (Right)" }
              ]},
              { "slot": "hairSideL", "label": "Side Hair (L)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_M::mao-ao_braid-L", "label": "Braid (Left)" }
              ]},
              { "slot": "facialHair", "label": "Facial Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mashtzarr_M::mashtz_wildbeard", "label": "Wild Beard" },
                { "id": "appearance::Mashtzarr_M::mashtz_grandbeard", "label": "Grand Beard" }
              ]}
            ],
            "colorOptions": [
              { "label": "Earth",   "h": -70,  "s": -0.80, "v": -0.55 },
              { "label": "Olive",   "h": -40,  "s": -0.70, "v": -0.45 },
              { "label": "Sage",    "h":   0,  "s": -0.70, "v": -0.30 },
              { "label": "Seafoam", "h":  30,  "s": -0.60, "v": -0.15 },
              { "label": "Ash",     "h":  10,  "s": -0.90, "v":  0.25 },
              { "label": "Onyx",    "h":   0,  "s": -0.90, "v": -0.85 },
              { "label": "Brown",   "h": -113, "s": -0.45, "v": -0.45 },
              { "label": "Rust",    "h": -143, "s": -0.40, "v": -0.40 },
              { "label": "Amber",   "h": -113, "s": -0.35, "v": -0.25 },
              { "label": "Ochre",   "h":  -83, "s": -0.45, "v": -0.20 },
              { "label": "Lichen",  "h":  -23, "s": -0.55, "v": -0.25 },
              { "label": "Slate",   "h":   77, "s": -0.75, "v": -0.20 }
            ]
          },
          "female": {
            "slots": [
              { "slot": "hairFront", "label": "Front Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_F::mao-ao_tuft", "label": "Tuft" },
                { "id": "appearance::Mao-ao_F::mao-ao_forwardtuft_short", "label": "Forward Tuft (Short)" },
                { "id": "appearance::Mao-ao_F::mao-ao_forwardtuft_long", "label": "Forward Tuft (Long)" }
              ]},
              { "slot": "hairBack", "label": "Back Hair", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_F::mao-ao_splayedknot_medium", "label": "Splayed Knot" },
                { "id": "appearance::Mao-ao_F::mao-ao_long_ponytail", "label": "Long Ponytail" }
              ]},
              { "slot": "hairSide", "label": "Side Hair (R)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_F::mao-ao_shoulder_length_drape", "label": "Shoulder Drape" },
                { "id": "appearance::Mao-ao_F::mao-ao_braid-R", "label": "Braid (Right)" },
                { "id": "appearance::Mao-ao_F::mao-ao_braidcluster-R", "label": "Braid Cluster (Right)" }
              ]},
              { "slot": "hairSideL", "label": "Side Hair (L)", "options": [
                { "id": null, "label": "None" },
                { "id": "appearance::Mao-ao_F::mao-ao_braid-L", "label": "Braid (Left)" }
              ]}
            ],
            "colorOptions": [
              { "label": "Earth",   "h": -70,  "s": -0.80, "v": -0.55 },
              { "label": "Olive",   "h": -40,  "s": -0.70, "v": -0.45 },
              { "label": "Sage",    "h":   0,  "s": -0.70, "v": -0.30 },
              { "label": "Seafoam", "h":  30,  "s": -0.60, "v": -0.15 },
              { "label": "Ash",     "h":  10,  "s": -0.90, "v":  0.25 },
              { "label": "Onyx",    "h":   0,  "s": -0.90, "v": -0.85 },
              { "label": "Brown",   "h": -113, "s": -0.45, "v": -0.45 },
              { "label": "Rust",    "h": -143, "s": -0.40, "v": -0.40 },
              { "label": "Amber",   "h": -113, "s": -0.35, "v": -0.25 },
              { "label": "Ochre",   "h":  -83, "s": -0.45, "v": -0.20 },
              { "label": "Lichen",  "h":  -23, "s": -0.55, "v": -0.25 },
              { "label": "Slate",   "h":   77, "s": -0.75, "v": -0.20 }
            ]
          }
        }
      }
    },

    "trickBones": {
      "defaultUnlocked": ["smuggle", "trap", "punish"],
      "defaultLoadout": ["smuggle", "trap", "punish", "smuggle", "trap", "punish"],
      "loadoutSize": 6,
      "summaryDisplay": {
        "glyphSizePx": 14,
        "multiplyGlyphScale": 0.75,
        "gapPx": 6,
        "rowGapPx": 4,
        "marginTopPx": 6,
        "maxWidthPx": 220,
        "fontSizeRem": 0.68,
        "letterSpacingEm": 0.05,
        "seatAmountFontSize": "160%",
        "deckAmountFontSize": "250%",
        "seatAmountColumnMinEm": 1.2,
        "deckAmountColumnMinEm": 1.5,
        "amountFontFamily": "'KhymeryyanRomanLetters+Numbers', Inter, system-ui, sans-serif",
        "seatColor": "#fff",
        "deckColor": "#fff",
        "arrowText": "\u00A0",
        "glyphFilter": "brightness(0) invert(1) drop-shadow(0 1px 2px rgba(0,0,0,0.55))",
        "deckGlyphFilter": "brightness(0) invert(1) drop-shadow(0 1px 2px rgba(0,0,0,0.55))",
        "multiplyGlyphFilter": "brightness(0) invert(1) drop-shadow(0 1px 2px rgba(0,0,0,0.55))"
      },
      "definitions": {
        "smuggle": {
          "id": "smuggle",
          "label": "Smuggle Bone",
          "description": "When your Smuggle claim passes without challenge, its non-Smuggle claimed cards leave the table and go into another player's hand; human Smuggle users choose the target seat.",
          "wild": false
        },
        "trap": {
          "id": "trap",
          "label": "Trap Bone",
          "description": "If your challenged Trap claim is truthful and the challenge fails, transfer up to the claim size from your hand to the challenger; human defenders choose cards with state.trapSelection.",
          "wild": true
        },
        "punish": {
          "id": "punish",
          "label": "Punish Bone",
          "description": "During challenge betting, the challenger may arm Punish before opening, raising, or calling. Arming consumes one Punish card; if the challenge succeeds, the challenger gives claim-size cards to the challenged player.",
          "wild": false
        }
      },
      "npcArchetypes": [
        { "id": "balanced", "weight": 3, "loadoutWeights": { "smuggle": 1, "trap": 1, "punish": 1 } },
        { "id": "trickster", "weight": 2, "loadoutWeights": { "smuggle": 2, "trap": 2, "punish": 1 } },
        { "id": "enforcer", "weight": 2, "loadoutWeights": { "smuggle": 1, "trap": 1, "punish": 2 } }
      ]
    },
    "nameGeneration": {
      "defaultCultureId": "mao_ao",
      "seedPrefix": "madiao-player",
      "aiCultureSelection": {
        "usePortraitSpeciesCulture": true,
        "fallbackCultureId": "mao_ao",
        "speciesToCultureId": {
          "mao_ao": "mao_ao",
          "mao-ao": "mao_ao",
          "kenkari": "kenkari",
          "rakakoan": "kenkari",
          "tletingan": "slagothim",
          "engh_sho": "engh_sho",
          "engh-sho": "engh_sho",
          "harlyao": "harlyao",
          "harlyao-skeleton": "harlyao"
        }
      },
      "cultures": {
        "mao_ao": {
          "id": "mao_ao",
          "displayName": "Mao-ao",
          "casing": "title",
          "birthRules": {
            "surnameFromParent": false,
            "maleFirstInitialMatchesSurnameFirstLetter": true
          },
          "marriageRules": {
            "wifeTakesHusbandSurname": true,
            "wifePrefixesHusbandFirstInitial": true
          },
          "positionedSyllables": {
            "pools": {
              "consonants": ["w", "r", "t", "y", "p", "s", "f", "g", "h", "j", "b", "n", "m", "k", "d"],
              "clusters": ["sh", "hy", "br", "dr", "fr", "gr", "pr", "sr", "shr", "tr"],
              "vowels": ["a", "e", "i", "o", "u", "ai", "ao"],
              "diphthongs": ["ai", "ao"]
            },
            "firstName": {
              "syllables": { "min": 3, "max": 3 },
              "first": {
                "female": { "patterns": ["V", "Vn", "Vng"] },
                "male": { "patterns": ["CV", "CVn", "CVng", "CVr"] }
              },
              "middle": {
                "female": { "patterns": ["CV", "CVn"] },
                "male": { "patterns": ["CV", "CVn", "CVr"] }
              },
              "last": {
                "male": { "patterns": ["jei", "ji", "jo", "CV{e}", "CV{i}", "CV{o}", "CV{u}", "CV{ai}"] },
                "female": { "patterns": ["CV{a}", "CV{i}", "CV{ai}"] }
              },
              "conditionalLast": {}
            },
            "lastName": {
              "syllables": { "exact": 2 },
              "deriveFromFirstNameMaleRules": true
            }
          }
        },
        "kenkari": {
          "id": "kenkari",
          "displayName": "Kenkari",
          "casing": "title",
          "kenkariRules": {
            "phonology": {
              "consonants": ["b", "g", "h", "k", "m", "n", "p", "r", "t"],
              "consonantWeights": { "b": 1, "g": 7, "h": 7, "k": 11, "m": 10, "n": 10, "p": 8, "r": 8, "t": 8 },
              "finalConsonantWeights": { "b": 1, "g": 4, "h": 3, "k": 12, "m": 12, "n": 13, "p": 5, "r": 3, "t": 4 },
              "postGlottalFinalConsonantWeights": { "b": 1, "g": 3, "h": 2, "k": 12, "m": 12, "n": 14, "p": 3, "r": 1, "t": 2 },
              "vowels": ["a", "e", "i", "o", "u", "ai", "ey"],
              "vowelWeights": { "a": 11, "e": 4, "i": 11, "o": 8, "u": 10, "ai": 4, "ey": 4 },
              "finalVowelWeights": { "a": 12, "i": 13, "o": 4, "u": 11, "ai": 5, "ey": 0, "ao": 5 },
              "finalOnlyVowels": ["ao"],
              "minPhonemes": 2,
              "maxPhonemes": 4,
              "templateWeights": [
                { "pattern": ["V", "'V", "CV"], "weight": 18, "label": "V'CV" },
                { "pattern": ["CV", "'V"], "weight": 18, "label": "CV'V" },
                { "pattern": ["CV", "CV"], "weight": 18, "label": "CVCV" },
                { "pattern": ["CV", "'V", "CV"], "weight": 16, "label": "CV'VCV" },
                { "pattern": ["CV", "CV", "CV"], "weight": 12, "label": "CVCVCV" },
                { "pattern": ["V", "'V", "CV", "CV"], "weight": 8, "label": "V'VCVCV" }
              ]
            },
            "surnameRules": {
              "malePrefix": "ao",
              "femalePrefix": "u"
            }
          }
        },
        "slagothim": {
          "id": "slagothim",
          "displayName": "Slagothim",
          "casing": "title",
          "slagothimRules": {
            "locations": ["Ikinga", "Bahangi", "Hatonga", "Rahingi", "B'bonga", "Niringi", "Ununga", "Gorungi"],
            "firstConsonants": ["b", "g", "n", "p", "t", "d", "k", "m", "sl", "shr", "tr", "gr", "br", "gl"],
            "firstConsonantClusters": ["sl", "shr", "tr", "gr", "br", "gl"],
            "vowels": ["a", "e", "i", "o", "u"],
            "secondConsonants": ["b", "g", "p", "t", "d", "k", "r", "n", "ng"],
            "rareSecondConsonantCluster": "mn",
            "maleSlOnlyEndings": ["o", "u"],
            "femaleSlOnlyEndings": ["a", "i"],
            "maleSuffix": "mir",
            "femaleSuffix": "mira",
            "startWithSlChance": 0.58,
            "slNameUsesSuffixChance": 0.2,
            "optionalBridgeVowelChance": 0.55,
            "mnClusterChance": 0.08
          }
        },
        "engh_sho": {
          "id": "engh_sho",
          "displayName": "Engh-sho",
          "casing": "title",
          "enghShoRules": {
            "firstNameWordList": [
              "acorn", "ael", "aestel", "amber", "amethyst", "awl", "bar", "barb", "bead", "bean",
              "bell", "beryl", "billet", "bit", "blade", "bladelet", "blank", "block", "bodkin", "bone",
              "borer", "boss", "brad", "brooch", "buckle", "bud", "burin", "burr", "button", "cake",
              "carnelian", "catch", "catchplate", "chalcedony", "chape", "chisel", "chip", "clasp",
              "coil", "coin", "comb", "cone", "core", "counter", "cramp", "crucible", "crystal", "cube",
              "cup", "cupel", "cylinder", "die", "disc", "dowel", "drop", "dyse", "earring", "emerald",
              "eyelet", "farthing", "ferrule", "file", "firestone", "flan", "flint", "fork", "garnet",
              "gem", "gim", "gimstan", "gouge", "grain", "graver", "hasp", "hinge", "hobnail", "hone",
              "hook", "hring", "husk", "hwirfel", "ingot", "jasper", "jewel", "kernel", "key", "knife",
              "knob", "knucklebone", "lamp", "leaf", "link", "lock", "lodestone", "loop", "matrix",
              "mirror", "mount", "naegl", "nail", "needle", "nut", "obol", "onyx", "opal", "peg",
              "pendant", "pening", "penny", "pin", "pinhead", "pip", "pit", "plaque", "plug", "pod",
              "point", "preon", "probe", "punch", "quartz", "reed", "rind", "ring", "rivet", "rod",
              "root", "roundel", "ruby", "sapphire", "sceat", "sceatt", "scraper", "seed", "shell",
              "sherd", "shuttle", "sliver", "socket", "spatula", "spindle", "spinel", "spool", "spoon",
              "sprig", "stalk", "stan", "stem", "sticca", "stone", "stud", "styca", "stylus", "tablet",
              "tack", "tag", "tally", "terminal", "tessera", "thimble", "thorn", "tip", "toggle",
              "token", "tooth", "tube", "twig", "wedge", "weight", "whetstone", "whorl", "wire"
            ],
            "firstNameGenderRules": {
              "maleReplacements": {
                "amber": "gold-resin",
                "amethyst": "purple-stone",
                "barb": "sharp-point",
                "beryl": "green-gem",
                "crystal": "clear-stone",
                "emerald": "green-jewel",
                "jewel": "fine-gem",
                "opal": "milk-gem",
                "ruby": "red-gem",
                "sapphire": "blue-gem"
              },
              "femaleReplacements": {
                "brad": "small-nail",
                "bud": "new-leaf",
                "jasper": "spotted-stone",
                "stan": "grey-stone"
              }
            },
            "surname": {
              "syllables": { "min": 2, "max": 3 },
              "onsetConsonants": ["n", "m", "k", "t", "p", "l", "w", "y", "h"],
              "onsetWeights": { "n": 16, "m": 13, "k": 13, "t": 13, "p": 11, "l": 5, "w": 4, "y": 4, "h": 4 },
              "vowelOnsetChance": 0.1,
              "vowels": ["a", "u", "i"],
              "vowelWeights": { "a": 20, "u": 16, "i": 4 },
              "midCodas": ["k", "n", "p"],
              "midCodaChance": 0.5,
              "finalPlosives": ["k", "p", "t", "b", "d", "g", "kk", "pp", "tt", "nk", "mp", "nt", "lk", "rk"],
              "finalPlosiveWeights": {
                "k": 22, "p": 14, "t": 8,
                "b": 2, "d": 2, "g": 2,
                "kk": 10, "pp": 6, "tt": 4,
                "nk": 10, "mp": 6, "nt": 5, "lk": 4, "rk": 4
              }
            }
          }
        },
        "harlyao": {
          "id": "harlyao",
          "displayName": "Harlyao",
          "casing": "title",
          "harlyaoRules": {
            "firstParts": ["na", "az", "im", "kril", "am", "nar", "gar", "mal", "il", "ur", "zan", "hal", "dran", "gril", "kal", "an", "zen", "mar", "lor", "rak", "ir", "ran", "kar", "zul", "orl", "ga", "va", "ha"],
            "middleParts": ["na", "gar", "la", "ri", "ra", "ha", "mi", "nar", "nu", "ril", "ar", "ma", "zul", "va", "gal", "lu", "n"],
            "lastParts": ["hi", "lu", "lao", "larg", "nao", "ri", "ra", "na", "aru", "ar", "an", "il", "ir", "or", "ur", "gar", "ga", "nir", "kal", "arg", "lar", "ma", "ha", "no", "za", "ai"],
            "surnameFirstParts": ["gar", "kril", "az", "mal", "nar", "zan", "hal", "dran", "gril", "kal", "zen", "mar", "lor", "rak", "ran", "kar", "zul", "orl", "var", "am", "im", "grar", "tarl"],
            "surnameLastParts": ["gar", "larg", "kal", "ril", "nar", "arg", "lur", "mar", "nil", "rak", "lan", "ral", "har", "nir", "zar", "kul", "gal", "ran", "lar", "ai", "nao"],
            "threePartChance": 0.38,
            "bridgeConsonants": ["n", "l", "r", "g", "k", "m", "h"],
            "reservedNames": ["Nanahi", "Azgarlu", "Imlao"]
          }
        }
      }
    },
    "account": {
      "bronzePassiveMax": 30,
      "bronzePassiveRateMs": 300000,
      "shopCatalog": [
        { "id": "appearance::hat::basic_headband",       "label": "Basic Headband",        "price": 35, "category": "hat",      "description": "A simple cloth headband." },
        { "id": "appearance::hat::leather_headband",     "label": "Leather Headband",      "price": 40, "category": "hat",      "description": "A sturdy leather headband.", "material": "leather" },
        { "id": "appearance::hat::riverlandskasa_low",   "label": "Riverland Kasa (Low)",  "price": 45, "category": "hat",      "description": "Traditional riverland hat, worn low.", "material": "rigid_fiber", "dyeGroup": "fiber" },
        { "id": "appearance::hat::riverlandskasa_tight", "label": "Riverland Kasa (Tight)", "price": 45, "category": "hat",      "description": "Traditional riverland hat, tight fit.", "material": "rigid_fiber", "dyeGroup": "fiber" },
        { "id": "appearance::hat::riverlandskasa_wide",  "label": "Riverland Kasa (Wide)", "price": 45, "category": "hat",      "description": "Traditional riverland hat, wide brim.", "material": "rigid_fiber", "dyeGroup": "fiber" },
        { "id": "appearance::hat::bowlkasa", "label": "Bowl-Kasa", "price": 55, "category": "hat", "description": "A carved wooden bowl-kasa; artwork follows its wearer's species and gender.", "material": "wood" },
        { "id": "pants_basic",      "label": "Basic Pants",       "price": 35, "category": "pants",    "description": "Plain cloth pants that follow the wearer's legs.", "material": "cloth" },
        { "id": "draped_pants", "label": "Draped Pants", "price": 50, "category": "pants", "usesB": true, "description": "Cloth pants with a separately dyed drape.", "material": "cloth" },
        { "id": "layered_skirt", "label": "Layered Skirt", "price": 50, "category": "pants", "description": "An overlapping cloth skirt.", "material": "cloth" },
        { "id": "tankan_tunic",     "label": "Tankan Tunic",      "price": 50, "category": "torso",    "description": "A fitted tankan-style tunic." },
        { "id": "bandolier1",       "label": "Bandolier",         "price": 40, "category": "torso",    "description": "A rugged leather bandolier.", "material": "leather" },
        { "id": "tankan_bodywrap",  "label": "Tankan Body Wrap",  "price": 60, "category": "overwear", "description": "A wrapped ceremonial bodywrap." },
        { "id": "fine_bodywrap", "label": "Fine Body Wrap", "price": 80, "category": "overwear", "usesB": true, "description": "A fitted cloth body wrap with separately dyed shoulder trim.", "material": "cloth" },
        { "id": "rugged_poncho", "label": "Rugged Poncho", "price": 70, "category": "overwear", "description": "A reinforced poncho layered with a rugged body wrap.", "material": "cloth" },
        { "id": "rounded_pauldron", "label": "Rounded Pauldrons", "price": 0, "category": "pauldron", "description": "Smith-forged shoulder armor whose color and patina come from its metal.", "material": "metal", "smithOnly": true, "dyeable": false },
        { "id": "fine_poncho", "label": "Fine Poncho", "price": 80, "category": "overwear", "description": "A finely trimmed cloth poncho.", "material": "cloth" },
        { "id": "fine_hood",        "label": "Fine Hood",         "price": 60, "category": "hood",     "description": "A finely crafted hood with trim." },
        { "id": "simple_hood", "label": "Simple Hood", "price": 40, "category": "hood", "material": "cloth", "description": "A plain hood; its fabric takes one cloth dye." },
        { "id": "fur_lined_hood", "label": "Fur-lined Hood", "price": 0, "category": "hood", "material": "leather", "description": "A dyeable cloth hood with naturally colored fur trim, crafted at a loom with one hide." }
      ]
    },
    "dyes": {
      "swatchBase": "#7dc89a",
      // Mystery dye purchases use this single config value through ScratchbonesAccount.
      "mysteryDyePrice": 35,
      "hueFamilies": [
        { "id": "red", "label": "Red", "abbreviation": "R", "hueAngle": 0 },
        { "id": "red_orange", "label": "Red-Orange", "abbreviation": "R/O", "hueAngle": 15 },
        { "id": "orange", "label": "Orange", "abbreviation": "O", "hueAngle": 30 },
        { "id": "yellow_orange", "label": "Yellow-Orange", "abbreviation": "O/Y", "hueAngle": 45 },
        { "id": "yellow", "label": "Yellow", "abbreviation": "Y", "hueAngle": 60 },
        { "id": "yellow_green", "label": "Yellow-Green", "abbreviation": "Y/G", "hueAngle": 90 },
        { "id": "green", "label": "Green", "abbreviation": "G", "hueAngle": 120 },
        { "id": "green_blue", "label": "Green-Blue", "abbreviation": "G/B", "hueAngle": 180 },
        { "id": "blue", "label": "Blue", "abbreviation": "B", "hueAngle": 240 },
        { "id": "blue_indigo", "label": "Blue-Indigo", "abbreviation": "B/I", "hueAngle": 255 },
        { "id": "indigo", "label": "Indigo", "abbreviation": "I", "hueAngle": 270 },
        { "id": "indigo_violet", "label": "Indigo-Violet", "abbreviation": "I/V", "hueAngle": 285 },
        { "id": "violet", "label": "Violet", "abbreviation": "V", "hueAngle": 300 }
      ],
      "variants": [
        { "id": "pure", "label": "Pure", "saturationPercent": 100, "brightnessPercent": 100 },
        { "id": "bright", "label": "Bright", "saturationPercent": 60, "brightnessPercent": 100 },
        { "id": "pale", "label": "Pale", "saturationPercent": 30, "brightnessPercent": 100 },
        { "id": "deep", "label": "Deep", "saturationPercent": 100, "brightnessPercent": 55 },
        { "id": "muted", "label": "Muted", "saturationPercent": 60, "brightnessPercent": 55 },
        { "id": "dusty", "label": "Dusty", "saturationPercent": 30, "brightnessPercent": 55 },
        { "id": "shadow", "label": "Shadow", "saturationPercent": 100, "brightnessPercent": 35 },
        { "id": "dark_muted", "label": "Dark Muted", "saturationPercent": 60, "brightnessPercent": 35 },
        { "id": "smoky", "label": "Smoky", "saturationPercent": 30, "brightnessPercent": 35 }
      ],
      "neutrals": [
        { "id": "white", "label": "White", "hex": "#FFFFFF", "acquisition": "achievement", "unlockSource": "achievement_future" },
        { "id": "silver", "label": "Silver", "hex": "#C0C0C0", "acquisition": "starter" },
        { "id": "gray", "label": "Gray", "hex": "#808080", "acquisition": "starter" },
        { "id": "charcoal", "label": "Charcoal", "hex": "#333333", "acquisition": "achievement", "unlockSource": "achievement_future" },
        { "id": "cream", "label": "Cream", "hex": "#FFF0CC", "acquisition": "starter" },
        { "id": "brown", "label": "Brown", "hex": "#7A4A24", "acquisition": "starter" }
      ],
      "categories": [
        { "id": "red", "label": "Red" },
        { "id": "red_orange", "label": "Red-Orange" },
        { "id": "orange", "label": "Orange" },
        { "id": "yellow_orange", "label": "Yellow-Orange" },
        { "id": "yellow", "label": "Yellow" },
        { "id": "yellow_green", "label": "Yellow-Green" },
        { "id": "green", "label": "Green" },
        { "id": "green_blue", "label": "Green-Blue" },
        { "id": "blue", "label": "Blue" },
        { "id": "blue_indigo", "label": "Blue-Indigo" },
        { "id": "indigo", "label": "Indigo" },
        { "id": "indigo_violet", "label": "Indigo-Violet" },
        { "id": "violet", "label": "Violet" },
        { "id": "neutral", "label": "Neutral" }
      ],
      "mysteryPools": [
        { "id": "red", "shopId": "mystery_dye_red", "label": "Red Mystery Dye", "hueFamilies": ["Red", "Red-Orange"], "description": "Grants one unowned Red or Red-Orange dye." },
        { "id": "orange", "shopId": "mystery_dye_orange", "label": "Orange Mystery Dye", "hueFamilies": ["Red-Orange", "Orange", "Yellow-Orange"], "description": "Grants one unowned Red-Orange, Orange, or Yellow-Orange dye." },
        { "id": "yellow", "shopId": "mystery_dye_yellow", "label": "Yellow Mystery Dye", "hueFamilies": ["Yellow-Orange", "Yellow", "Yellow-Green"], "description": "Grants one unowned Yellow-Orange, Yellow, or Yellow-Green dye." },
        { "id": "green", "shopId": "mystery_dye_green", "label": "Green Mystery Dye", "hueFamilies": ["Yellow-Green", "Green", "Green-Blue"], "description": "Grants one unowned Yellow-Green, Green, or Green-Blue dye." },
        { "id": "blue", "shopId": "mystery_dye_blue", "label": "Blue Mystery Dye", "hueFamilies": ["Green-Blue", "Blue", "Blue-Indigo"], "description": "Grants one unowned Green-Blue, Blue, or Blue-Indigo dye." },
        { "id": "indigo", "shopId": "mystery_dye_indigo", "label": "Indigo Mystery Dye", "hueFamilies": ["Blue-Indigo", "Indigo", "Indigo-Violet"], "description": "Grants one unowned Blue-Indigo, Indigo, or Indigo-Violet dye." },
        { "id": "violet", "shopId": "mystery_dye_violet", "label": "Violet Mystery Dye", "hueFamilies": ["Indigo-Violet", "Violet"], "description": "Grants one unowned Indigo-Violet or Violet dye." }
      ],
      "starterDyeIds": [
        "dye:CLOTH:dusty_red",
        "dye:CLOTH:dusty_red_orange",
        "dye:CLOTH:dusty_orange",
        "dye:CLOTH:dusty_yellow_orange",
        "dye:CLOTH:dusty_yellow",
        "dye:CLOTH:dusty_yellow_green",
        "dye:CLOTH:dusty_green",
        "dye:CLOTH:dusty_green_blue",
        "dye:CLOTH:dusty_blue",
        "dye:CLOTH:dusty_blue_indigo",
        "dye:CLOTH:dusty_indigo",
        "dye:CLOTH:dusty_indigo_violet",
        "dye:CLOTH:dusty_violet",
        "dye:CLOTH:silver",
        "dye:CLOTH:gray",
        "dye:CLOTH:cream",
        "dye:CLOTH:brown"
      ],
      "legacyDyeMigrations": {
        "dye:CLOTH:red": "dye:CLOTH:dusty_red",
        "dye:CLOTH:orange": "dye:CLOTH:dusty_orange",
        "dye:CLOTH:yellow": "dye:CLOTH:dusty_yellow",
        "dye:CLOTH:green": "dye:CLOTH:dusty_green",
        "dye:CLOTH:blue": "dye:CLOTH:dusty_blue",
        "dye:CLOTH:purple": "dye:CLOTH:dusty_violet",
        "dye:CLOTH:brown": "dye:CLOTH:brown",
        "dye:CLOTH:black": "dye:CLOTH:gray",
        "dye:CLOTH:white": "dye:CLOTH:silver",
        "dye:CLOTH:grey": "dye:CLOTH:gray",
        "dye:CLOTH:navy": "dye:CLOTH:shadow_blue",
        "dye:CLOTH:scarlet": "dye:CLOTH:pure_red",
        "dye:CLOTH:gold": "dye:CLOTH:bright_yellow",
        "dye:CLOTH:violet": "dye:CLOTH:pure_violet",
        "dye:CLOTH:forest": "dye:CLOTH:deep_green",
        "dye:CLOTH:ivory": "dye:CLOTH:cream",
        "dye:CLOTH:wine": "dye:CLOTH:shadow_red",
        "dye:CLOTH:cobalt": "dye:CLOTH:deep_blue",
        "dye:CLOTH:saddlebrown": "dye:CLOTH:brown",
        "dye:CLOTH:rust": "dye:CLOTH:deep_orange",
        "dye:CLOTH:sand": "dye:CLOTH:pale_yellow_orange",
        "dye:CLOTH:sienna": "dye:CLOTH:muted_orange",
        "dye:CLOTH:carmine": "dye:CLOTH:shadow_red",
        "dye:CLOTH:vermilion": "dye:CLOTH:bright_red_orange",
        "dye:CLOTH:rose": "dye:CLOTH:bright_violet",
        "dye:CLOTH:ruby": "dye:CLOTH:deep_red",
        "dye:CLOTH:brick": "dye:CLOTH:muted_red_orange",
        "dye:CLOTH:garnet": "dye:CLOTH:shadow_red",
        "dye:CLOTH:poppy": "dye:CLOTH:pure_red_orange",
        "dye:CLOTH:currant": "dye:CLOTH:dark_muted_red",
        "dye:CLOTH:claret": "dye:CLOTH:deep_red",
        "dye:CLOTH:coral_red": "dye:CLOTH:bright_red_orange",
        "dye:CLOTH:tangerine": "dye:CLOTH:pure_orange",
        "dye:CLOTH:persimmon": "dye:CLOTH:bright_orange",
        "dye:CLOTH:apricot": "dye:CLOTH:pale_orange",
        "dye:CLOTH:burnt_orange": "dye:CLOTH:deep_orange",
        "dye:CLOTH:pumpkin": "dye:CLOTH:muted_orange",
        "dye:CLOTH:ochre": "dye:CLOTH:muted_yellow_orange",
        "dye:CLOTH:copperleaf": "dye:CLOTH:muted_orange",
        "dye:CLOTH:marigold": "dye:CLOTH:bright_yellow_orange",
        "dye:CLOTH:flame": "dye:CLOTH:pure_red_orange",
        "dye:CLOTH:cantaloupe": "dye:CLOTH:pale_orange",
        "dye:CLOTH:lemon": "dye:CLOTH:pure_yellow",
        "dye:CLOTH:saffron": "dye:CLOTH:bright_yellow_orange",
        "dye:CLOTH:citrine": "dye:CLOTH:bright_yellow",
        "dye:CLOTH:honey": "dye:CLOTH:muted_yellow_orange",
        "dye:CLOTH:maize": "dye:CLOTH:pale_yellow",
        "dye:CLOTH:mustard": "dye:CLOTH:muted_yellow",
        "dye:CLOTH:butter": "dye:CLOTH:pale_yellow",
        "dye:CLOTH:flax": "dye:CLOTH:pale_yellow_orange",
        "dye:CLOTH:canary": "dye:CLOTH:bright_yellow",
        "dye:CLOTH:dandelion": "dye:CLOTH:pure_yellow",
        "dye:CLOTH:emerald": "dye:CLOTH:bright_green",
        "dye:CLOTH:malachite": "dye:CLOTH:deep_green",
        "dye:CLOTH:viridian": "dye:CLOTH:muted_green_blue",
        "dye:CLOTH:fern": "dye:CLOTH:muted_green",
        "dye:CLOTH:olive": "dye:CLOTH:dark_muted_yellow_green",
        "dye:CLOTH:mint": "dye:CLOTH:pale_green",
        "dye:CLOTH:pine": "dye:CLOTH:shadow_green",
        "dye:CLOTH:laurel": "dye:CLOTH:dusty_green",
        "dye:CLOTH:shamrock": "dye:CLOTH:bright_green",
        "dye:CLOTH:seafoam": "dye:CLOTH:pale_green_blue",
        "dye:CLOTH:sapphire": "dye:CLOTH:deep_blue",
        "dye:CLOTH:cerulean": "dye:CLOTH:bright_blue",
        "dye:CLOTH:sky": "dye:CLOTH:pale_blue",
        "dye:CLOTH:indigo": "dye:CLOTH:deep_indigo",
        "dye:CLOTH:lapis": "dye:CLOTH:muted_blue",
        "dye:CLOTH:turquoise": "dye:CLOTH:bright_green_blue",
        "dye:CLOTH:prussian": "dye:CLOTH:shadow_blue",
        "dye:CLOTH:cornflower": "dye:CLOTH:pale_blue",
        "dye:CLOTH:steel": "dye:CLOTH:muted_blue",
        "dye:CLOTH:aegean": "dye:CLOTH:dark_muted_blue",
        "dye:CLOTH:lavender": "dye:CLOTH:pale_violet",
        "dye:CLOTH:plum": "dye:CLOTH:muted_violet",
        "dye:CLOTH:mauve": "dye:CLOTH:pale_indigo_violet",
        "dye:CLOTH:orchid": "dye:CLOTH:bright_indigo_violet",
        "dye:CLOTH:byzantium": "dye:CLOTH:deep_violet",
        "dye:CLOTH:mulberry": "dye:CLOTH:muted_violet",
        "dye:CLOTH:lilac": "dye:CLOTH:pale_violet",
        "dye:CLOTH:grape": "dye:CLOTH:deep_indigo_violet",
        "dye:CLOTH:periwinkle": "dye:CLOTH:pale_blue_indigo",
        "dye:CLOTH:eggplant": "dye:CLOTH:dark_muted_violet"
      },
      "catalog": (() => {
        const hueFamilies = [
          { id: "red", label: "Red", hueAngle: 0 },
          { id: "red_orange", label: "Red-Orange", hueAngle: 15 },
          { id: "orange", label: "Orange", hueAngle: 30 },
          { id: "yellow_orange", label: "Yellow-Orange", hueAngle: 45 },
          { id: "yellow", label: "Yellow", hueAngle: 60 },
          { id: "yellow_green", label: "Yellow-Green", hueAngle: 90 },
          { id: "green", label: "Green", hueAngle: 120 },
          { id: "green_blue", label: "Green-Blue", hueAngle: 180 },
          { id: "blue", label: "Blue", hueAngle: 240 },
          { id: "blue_indigo", label: "Blue-Indigo", hueAngle: 255 },
          { id: "indigo", label: "Indigo", hueAngle: 270 },
          { id: "indigo_violet", label: "Indigo-Violet", hueAngle: 285 },
          { id: "violet", label: "Violet", hueAngle: 300 }
        ];
        const variants = [
          { id: "pure", label: "Pure", saturationPercent: 100, brightnessPercent: 100 },
          { id: "bright", label: "Bright", saturationPercent: 60, brightnessPercent: 100 },
          { id: "pale", label: "Pale", saturationPercent: 30, brightnessPercent: 100 },
          { id: "deep", label: "Deep", saturationPercent: 100, brightnessPercent: 55 },
          { id: "muted", label: "Muted", saturationPercent: 60, brightnessPercent: 55 },
          { id: "dusty", label: "Dusty", saturationPercent: 30, brightnessPercent: 55 },
          { id: "shadow", label: "Shadow", saturationPercent: 100, brightnessPercent: 35 },
          { id: "dark_muted", label: "Dark Muted", saturationPercent: 60, brightnessPercent: 35 },
          { id: "smoky", label: "Smoky", saturationPercent: 30, brightnessPercent: 35 }
        ];
        const neutrals = [
          { id: "white", label: "White", hex: "#FFFFFF", acquisition: "achievement", unlockSource: "achievement_future" },
          { id: "silver", label: "Silver", hex: "#C0C0C0", acquisition: "starter" },
          { id: "gray", label: "Gray", hex: "#808080", acquisition: "starter" },
          { id: "charcoal", label: "Charcoal", hex: "#333333", acquisition: "achievement", unlockSource: "achievement_future" },
          { id: "cream", label: "Cream", hex: "#FFF0CC", acquisition: "starter" },
          { id: "brown", label: "Brown", hex: "#7A4A24", acquisition: "starter" }
        ];
        const poolFamilies = {
          red: ["Red", "Red-Orange"],
          orange: ["Red-Orange", "Orange", "Yellow-Orange"],
          yellow: ["Yellow-Orange", "Yellow", "Yellow-Green"],
          green: ["Yellow-Green", "Green", "Green-Blue"],
          blue: ["Green-Blue", "Blue", "Blue-Indigo"],
          indigo: ["Blue-Indigo", "Indigo", "Indigo-Violet"],
          violet: ["Indigo-Violet", "Violet"]
        };
        function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }
        function rgbToHex(r, g, b) {
          return "#" + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("").toUpperCase();
        }
        function hsvToRgb(h, sPercent, vPercent) {
          const hNorm = ((Number(h) % 360) + 360) % 360;
          const s = clamp(sPercent, 0, 100) / 100;
          const v = clamp(vPercent, 0, 100) / 100;
          const c = v * s;
          const x = c * (1 - Math.abs(((hNorm / 60) % 2) - 1));
          const m = v - c;
          let r1 = 0, g1 = 0, b1 = 0;
          if (hNorm < 60) [r1, g1, b1] = [c, x, 0];
          else if (hNorm < 120) [r1, g1, b1] = [x, c, 0];
          else if (hNorm < 180) [r1, g1, b1] = [0, c, x];
          else if (hNorm < 240) [r1, g1, b1] = [0, x, c];
          else if (hNorm < 300) [r1, g1, b1] = [x, 0, c];
          else [r1, g1, b1] = [c, 0, x];
          return { r: (r1 + m) * 255, g: (g1 + m) * 255, b: (b1 + m) * 255 };
        }
        // Precomputed offline from the portrait/swatch filter fitter for the CSS chain:
        // hue-rotate(...) saturate(...) brightness(...). Keeping these values static avoids
        // running the expensive optimizer every time this config is evaluated.
        const fittedColors = {
          "dye:CLOTH:pure_red": { h: -139.268, s: 10.2, v: -0.699 },
          "dye:CLOTH:bright_red": { h: -139.268, s: 1.712, v: -0.255 },
          "dye:CLOTH:pale_red": { h: -139.268, s: -0.071, v: 0.08 },
          "dye:CLOTH:deep_red": { h: -139.268, s: 10.2, v: -0.835 },
          "dye:CLOTH:muted_red": { h: -139.268, s: 1.712, v: -0.591 },
          "dye:CLOTH:dusty_red": { h: -139.268, s: -0.063, v: -0.408 },
          "dye:CLOTH:shadow_red": { h: -139.268, s: 10.2, v: -0.895 },
          "dye:CLOTH:dark_muted_red": { h: -139.268, s: 1.674, v: -0.738 },
          "dye:CLOTH:smoky_red": { h: -139.268, s: -0.049, v: -0.625 },
          "dye:CLOTH:pure_red_orange": { h: -121.565, s: 4.392, v: -0.446 },
          "dye:CLOTH:bright_red_orange": { h: -121.77, s: 1.003, v: -0.105 },
          "dye:CLOTH:pale_red_orange": { h: -121.642, s: -0.229, v: 0.155 },
          "dye:CLOTH:deep_red_orange": { h: -121.642, s: 4.403, v: -0.697 },
          "dye:CLOTH:muted_red_orange": { h: -121.642, s: 1, v: -0.508 },
          "dye:CLOTH:dusty_red_orange": { h: -120.708, s: -0.228, v: -0.365 },
          "dye:CLOTH:shadow_red_orange": { h: -121.862, s: 4.436, v: -0.808 },
          "dye:CLOTH:dark_muted_red_orange": { h: -122.01, s: 0.986, v: -0.687 },
          "dye:CLOTH:smoky_red_orange": { h: -120.916, s: -0.217, v: -0.597 },
          "dye:CLOTH:pure_orange": { h: -101.25, s: 2.654, v: -0.193 },
          "dye:CLOTH:bright_orange": { h: -101.145, s: 0.686, v: 0.049 },
          "dye:CLOTH:pale_orange": { h: -101.407, s: -0.286, v: 0.23 },
          "dye:CLOTH:deep_orange": { h: -101.407, s: 2.661, v: -0.558 },
          "dye:CLOTH:muted_orange": { h: -101.407, s: 0.688, v: -0.425 },
          "dye:CLOTH:dusty_orange": { h: -101.407, s: -0.281, v: -0.325 },
          "dye:CLOTH:shadow_orange": { h: -100.957, s: 2.64, v: -0.717 },
          "dye:CLOTH:dark_muted_orange": { h: -102.167, s: 0.677, v: -0.636 },
          "dye:CLOTH:smoky_orange": { h: -99.925, s: -0.272, v: -0.57 },
          "dye:CLOTH:pure_yellow_orange": { h: -82.997, s: 2.085, v: 0.056 },
          "dye:CLOTH:bright_yellow_orange": { h: -82.826, s: 0.632, v: 0.2 },
          "dye:CLOTH:pale_yellow_orange": { h: -82.933, s: -0.256, v: 0.305 },
          "dye:CLOTH:deep_yellow_orange": { h: -82.933, s: 2.084, v: -0.42 },
          "dye:CLOTH:muted_yellow_orange": { h: -82.933, s: 0.632, v: -0.342 },
          "dye:CLOTH:dusty_yellow_orange": { h: -82.156, s: -0.247, v: -0.282 },
          "dye:CLOTH:shadow_yellow_orange": { h: -82.749, s: 2.08, v: -0.63 },
          "dye:CLOTH:dark_muted_yellow_orange": { h: -82.624, s: 0.618, v: -0.58 },
          "dye:CLOTH:smoky_yellow_orange": { h: -81.138, s: -0.234, v: -0.542 },
          "dye:CLOTH:pure_yellow": { h: -68.856, s: 1.933, v: 0.309 },
          "dye:CLOTH:bright_yellow": { h: -68.856, s: 0.707, v: 0.35 },
          "dye:CLOTH:pale_yellow": { h: -68.856, s: -0.171, v: 0.381 },
          "dye:CLOTH:deep_yellow": { h: -68.856, s: 1.933, v: -0.281 },
          "dye:CLOTH:muted_yellow": { h: -68.856, s: 0.707, v: -0.259 },
          "dye:CLOTH:dusty_yellow": { h: -68.856, s: -0.166, v: -0.242 },
          "dye:CLOTH:shadow_yellow": { h: -68.856, s: 1.933, v: -0.543 },
          "dye:CLOTH:dark_muted_yellow": { h: -68.856, s: 0.693, v: -0.529 },
          "dye:CLOTH:smoky_yellow": { h: -68.856, s: -0.156, v: -0.518 },
          "dye:CLOTH:pure_yellow_green": { h: -43.128, s: 2.137, v: 0.16 },
          "dye:CLOTH:bright_yellow_green": { h: -43.196, s: 0.732, v: 0.26 },
          "dye:CLOTH:pale_yellow_green": { h: -43.024, s: -0.188, v: 0.336 },
          "dye:CLOTH:deep_yellow_green": { h: -43.024, s: 2.14, v: -0.364 },
          "dye:CLOTH:muted_yellow_green": { h: -43.024, s: 0.733, v: -0.308 },
          "dye:CLOTH:dusty_yellow_green": { h: -43.024, s: -0.182, v: -0.267 },
          "dye:CLOTH:shadow_yellow_green": { h: -43.32, s: 2.133, v: -0.595 },
          "dye:CLOTH:dark_muted_yellow_green": { h: -42.528, s: 0.723, v: -0.561 },
          "dye:CLOTH:smoky_yellow_green": { h: -44.002, s: -0.175, v: -0.534 },
          "dye:CLOTH:pure_green": { h: -19.383, s: 3.135, v: 0.009 },
          "dye:CLOTH:bright_green": { h: -19.383, s: 1.14, v: 0.17 },
          "dye:CLOTH:pale_green": { h: -19.383, s: -0.037, v: 0.291 },
          "dye:CLOTH:deep_green": { h: -19.383, s: 3.135, v: -0.446 },
          "dye:CLOTH:muted_green": { h: -19.383, s: 1.14, v: -0.358 },
          "dye:CLOTH:dusty_green": { h: -19.383, s: -0.03, v: -0.292 },
          "dye:CLOTH:shadow_green": { h: -19.383, s: 3.135, v: -0.648 },
          "dye:CLOTH:dark_muted_green": { h: -19.383, s: 1.121, v: -0.591 },
          "dye:CLOTH:smoky_green": { h: -19.383, s: -0.018, v: -0.55 },
          "dye:CLOTH:pure_green_blue": { h: 40.732, s: 2.031, v: 0.111 },
          "dye:CLOTH:bright_green_blue": { h: 40.732, s: 0.641, v: 0.231 },
          "dye:CLOTH:pale_green_blue": { h: 40.732, s: -0.241, v: 0.322 },
          "dye:CLOTH:deep_green_blue": { h: 40.732, s: 2.031, v: -0.39 },
          "dye:CLOTH:muted_green_blue": { h: 40.732, s: 0.641, v: -0.324 },
          "dye:CLOTH:dusty_green_blue": { h: 40.732, s: -0.236, v: -0.275 },
          "dye:CLOTH:shadow_green_blue": { h: 40.732, s: 2.031, v: -0.612 },
          "dye:CLOTH:dark_muted_green_blue": { h: 40.732, s: 0.627, v: -0.57 },
          "dye:CLOTH:smoky_green_blue": { h: 40.732, s: -0.226, v: -0.539 },
          "dye:CLOTH:pure_blue": { h: 111.144, s: 36.783, v: -0.898 },
          "dye:CLOTH:bright_blue": { h: 111.144, s: 2.683, v: -0.374 },
          "dye:CLOTH:pale_blue": { h: 111.144, s: 0.121, v: 0.021 },
          "dye:CLOTH:deep_blue": { h: 111.144, s: 36.783, v: -0.944 },
          "dye:CLOTH:muted_blue": { h: 111.144, s: 2.683, v: -0.657 },
          "dye:CLOTH:dusty_blue": { h: 111.144, s: 0.131, v: -0.441 },
          "dye:CLOTH:shadow_blue": { h: 111.144, s: 36.783, v: -0.965 },
          "dye:CLOTH:dark_muted_blue": { h: 111.144, s: 2.621, v: -0.78 },
          "dye:CLOTH:smoky_blue": { h: 111.144, s: 0.149, v: -0.646 },
          "dye:CLOTH:pure_blue_indigo": { h: 123.759, s: 19.581, v: -0.823 },
          "dye:CLOTH:bright_blue_indigo": { h: 123.622, s: 2.263, v: -0.33 },
          "dye:CLOTH:pale_blue_indigo": { h: 123.707, s: 0.041, v: 0.043 },
          "dye:CLOTH:deep_blue_indigo": { h: 123.707, s: 19.617, v: -0.903 },
          "dye:CLOTH:muted_blue_indigo": { h: 123.707, s: 2.261, v: -0.632 },
          "dye:CLOTH:dusty_blue_indigo": { h: 124.333, s: 0.048, v: -0.428 },
          "dye:CLOTH:shadow_blue_indigo": { h: 123.56, s: 19.723, v: -0.939 },
          "dye:CLOTH:dark_muted_blue_indigo": { h: 123.46, s: 2.216, v: -0.764 },
          "dye:CLOTH:smoky_blue_indigo": { h: 124.194, s: 0.064, v: -0.638 },
          "dye:CLOTH:pure_indigo": { h: 137.079, s: 13.414, v: -0.747 },
          "dye:CLOTH:bright_indigo": { h: 137.148, s: 2.049, v: -0.284 },
          "dye:CLOTH:pale_indigo": { h: 136.976, s: 0.018, v: 0.066 },
          "dye:CLOTH:deep_indigo": { h: 136.976, s: 13.445, v: -0.862 },
          "dye:CLOTH:muted_indigo": { h: 136.976, s: 2.051, v: -0.607 },
          "dye:CLOTH:dusty_indigo": { h: 136.976, s: 0.026, v: -0.416 },
          "dye:CLOTH:shadow_indigo": { h: 137.272, s: 13.357, v: -0.911 },
          "dye:CLOTH:dark_muted_indigo": { h: 136.478, s: 2.01, v: -0.749 },
          "dye:CLOTH:smoky_indigo": { h: 137.95, s: 0.042, v: -0.63 },
          "dye:CLOTH:pure_indigo_violet": { h: 149.568, s: 10.696, v: -0.673 },
          "dye:CLOTH:bright_indigo_violet": { h: 149.693, s: 2.015, v: -0.239 },
          "dye:CLOTH:pale_indigo_violet": { h: 149.615, s: 0.047, v: 0.088 },
          "dye:CLOTH:deep_indigo_violet": { h: 149.615, s: 10.689, v: -0.82 },
          "dye:CLOTH:muted_indigo_violet": { h: 149.615, s: 2.015, v: -0.582 },
          "dye:CLOTH:dusty_indigo_violet": { h: 150.181, s: 0.059, v: -0.403 },
          "dye:CLOTH:shadow_indigo_violet": { h: 149.749, s: 10.668, v: -0.886 },
          "dye:CLOTH:dark_muted_indigo_violet": { h: 149.839, s: 1.974, v: -0.732 },
          "dye:CLOTH:smoky_indigo_violet": { h: 150.93, s: 0.078, v: -0.621 },
          "dye:CLOTH:pure_violet": { h: 160.617, s: 9.373, v: -0.598 },
          "dye:CLOTH:bright_violet": { h: 160.617, s: 2.107, v: -0.194 },
          "dye:CLOTH:pale_violet": { h: 160.617, s: 0.12, v: 0.11 },
          "dye:CLOTH:deep_violet": { h: 160.617, s: 9.373, v: -0.779 },
          "dye:CLOTH:muted_violet": { h: 160.617, s: 2.107, v: -0.558 },
          "dye:CLOTH:dusty_violet": { h: 160.617, s: 0.129, v: -0.391 },
          "dye:CLOTH:shadow_violet": { h: 160.617, s: 9.373, v: -0.86 },
          "dye:CLOTH:dark_muted_violet": { h: 160.617, s: 2.066, v: -0.717 },
          "dye:CLOTH:smoky_violet": { h: 160.617, s: 0.145, v: -0.614 },
          "dye:CLOTH:white": { h: -178, s: -1, v: 0.411 },
          "dye:CLOTH:silver": { h: -178, s: -1, v: 0.062 },
          "dye:CLOTH:gray": { h: -180, s: -1, v: -0.292 },
          "dye:CLOTH:charcoal": { h: -171, s: -1, v: -0.718 },
          "dye:CLOTH:cream": { h: -85.901, s: -0.522, v: 0.331 },
          "dye:CLOTH:brown": { h: -106.121, s: 1.187, v: -0.549 }
        };
        const catalog = [];
        hueFamilies.forEach((family, familyIndex) => {
          variants.forEach((variant, variantIndex) => {
            const rgb = hsvToRgb(family.hueAngle, variant.saturationPercent, variant.brightnessPercent);
            const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
            const label = variant.label + " " + family.label;
            const mysteryPools = Object.entries(poolFamilies)
              .filter(([, families]) => families.includes(family.label))
              .map(([poolId]) => poolId);
            catalog.push({
              id: "dye:CLOTH:" + variant.id + "_" + family.id,
              label,
              group: "cloth",
              dyeSlot: "CLOTH",
              dyeCategory: family.id,
              color: { ...fittedColors["dye:CLOTH:" + variant.id + "_" + family.id] },
              hueFamily: family.label,
              hueFamilyId: family.id,
              hueAngle: family.hueAngle,
              variant: variant.label,
              variantId: variant.id,
              saturationPercent: variant.saturationPercent,
              brightnessPercent: variant.brightnessPercent,
              hex,
              neutral: false,
              acquisition: variant.id === "dusty" ? "starter" : "mystery",
              mysteryPools,
              sortOrder: familyIndex * variants.length + variantIndex
            });
          });
        });
        neutrals.forEach((neutral, index) => {
          catalog.push({
            id: "dye:CLOTH:" + neutral.id,
            label: neutral.label,
            group: "cloth",
            dyeSlot: "CLOTH",
            dyeCategory: "neutral",
            color: { ...fittedColors["dye:CLOTH:" + neutral.id] },
            hex: neutral.hex,
            neutral: true,
            acquisition: neutral.acquisition,
            unlockSource: neutral.unlockSource,
            mysteryPools: [],
            sortOrder: hueFamilies.length * variants.length + index
          });
        });
        return catalog;
      })()
    },
    "chips": {
      "starting": 30,
      "challengeBaseTransfer": 1,
      "concedeRoundChipLoss": 1,
      "walletDisplay": {
        "tiers": [
          { "id": "sun", "value": 1 },
          { "id": "tinmoon", "value": 5 },
          { "id": "eclipse", "value": 20 }
        ],
        "maxIconsPerSeat": 18,
        "seatChipBadge": {
          "coinTierId": "tinmoon",
          "iconSizePx": 22,
          "gapPx": 6,
          "fontSizeRem": 0.82,
          "color": "var(--text)"
        }
      },
      "poolDisplay": {
        "maxIcons": 28,
        "widthPx": 275,
        "heightPx": 120,
        "coinSizePx": 63,
        "spreadXPx": 105,
        "spreadYPx": 35,
        "offsetXPx": 100,
        "offsetYPx": -48,
        "totalLabel": {
          "rightPx": 8,
          "bottomPx": 4,
          "fontSizePx": 48,
          "lineHeight": 1,
          "color": "#ffffff"
        }
      },
      "challengeStake": {
        "tiers": [
          { "id": "sun", "value": 1 },
          { "id": "tinmoon", "value": 5 },
          { "id": "eclipse", "value": 20 }
        ],
        "animation": {
          "openMs": 280,
          "callMs": 280,
          "raiseOutMs": 190,
          "raiseInMs": 300
        }
      },
      "transferAnimation": {
        "clusterMoveMs": 140,
        "anteMs": 120,
        "clearPayoutMs": 170,
        "multiAnteSettleDelayMs": 24,
        "easing": "cubic-bezier(0.22, 0.61, 0.36, 1)",
        "coinSizePx": 24,
        "maxIconsPerCluster": 10
      },
      "cards": {
        "transferAnimation": {
          "dealSpeedMultiplier": 2.0
        }
      },
      "clearReward": {
        "base": 1,
        "increment": 1
      },
      "ante": {
        "start": 2,
        "increment": 2
      }
    },
    "timers": {
      "challengeSeconds": 7,
      "challengeIntroMs": 1100,
      "aiThinkMs": 325,
      "aiDecisionDelays": {
        "turnMinMs": 210,
        "turnMaxMs": 650,
        "challengeMinMs": 180,
        "challengeMaxMs": 1100,
        "bettingMinMs": 100,
        "bettingMaxMs": 325,
        "challengeStaggerMs": 110
      }
    },
    "portrait": {
      // Tintable portrait PNG convention: alpha controls shape/opacity. The
      // default shade-fill transform maps the brightest eligible authored pixel
      // to the selected target color and scales every darker pixel from that
      // peak, preserving authored shading for bodies, animal markings, clothing,
      // and weaving. See getShadeFillCanvas in portrait-utils.js.
      "tinting": {
        "preserveNearBlackOutlines": true,
        "outlineThreshold": 0.08,
        "cacheEnabled": true,
        "legacyBodySwatchFallbackBase": "#7dc89a"
      },
      "xformPresets": {
        "A": { "ax": -0.2, "ay": 0, "scaleX": 2.55, "scaleY": 2.55, "rotDeg": 0 },
        "B": { "ax": -0.0983, "ay": -0.0809, "scaleX": 2.49, "scaleY": 2.49, "rotDeg": 0 },
        "C": { "ax": 0,       "ay": 0,       "scaleX": 1,    "scaleY": 1,    "rotDeg": 0 },
        "D": { "ax": 0,       "ay": 0,       "scaleX": 1,    "scaleY": 1,    "rotDeg": 0 }
      },
      "cosmetics": {
        "collaredTag": "collared",
        "shirtbeardIds": ["kenk_shirtbeard", "kenk_shirtbeard_f"],
        "collarLockedFacialHairIds": ["kenk_shirtbeard", "kenk_shirtbeard_f"]
      },
      "mouthExpressions": {
        "opacityByExpressionAndSpecies": {
          "neutral": {
            "mao-ao": 0,
            "engh-sho": 0
          }
        }
      },
      "expressions": {
        "available": ["neutral", "smile", "frown", "laugh"],
        "defaultResting": "neutral",
        "durationMs": 10000,
        "restingChipNeutralBandRatio": 0.15
      },
      "layering": {
        "hatUnderHoodTag": "hood-layer:under",
        "eyeAccessoryAboveUnderHoodHatTag": "layer:eye-accessory-above-under-hood-hat",
        "hoodHidesFacialHairTag": "hides-facial-hair",
        "hoodShowsFrontHairTag": "shows-front-hair"
      },
      "dyeableTintTags": {
        "TORSO": "dyeable:torso"
      },
      "randomization": {
        "minimumNpcClothingArticles": 1,
        "clothingSlots": ["hat", "hood", "mask", "torsoCosmetic", "armCosmetic"],
        "clothingRepairSlotPreference": ["torsoCosmetic", "armCosmetic", "hat", "hood"],
        "clothingOptionPoolsBySlot": {
          "hat": "hatOptions",
          "hood": "hoodOptions",
          "mask": "maskOptions",
          "torsoCosmetic": "torsoPortraitOptions",
          "armCosmetic": "armPortraitOptions"
        },
        "materialTags": {
          "cloth": "cloth"
        },
        "clothHoodColorSourceSlots": ["armCosmetic", "torsoCosmetic"],
        "npcRequiredClothingPaletteKeys": ["B", "C"],
        "clothingFallbackTintSlotsBySlot": {
          "hat": "HAT",
          "hood": "HOOD",
          "mask": "MASK",
          "torsoCosmetic": "CLOTH",
          "armCosmetic": "CLOTH"
        }
      },
      "blink": {
        "enabled": true,
        "minIntervalMs": 2500,
        "maxIntervalMs": 6000,
        "durationMs": 140,
        "flurryChance": 0.18,
        "flurryCountMin": 1,
        "flurryCountMax": 2,
        "flurryIntervalMs": 280
      },
      "emotes": {
        "laugh": {
          "puffCount": 3,
          "inflateDurationSeconds": 0.12,
          "deflateDurationSeconds": 0.14,
          "pauseDurationSeconds": 0.18,
          "settleDurationSeconds": 0.60,
          "mouthLaughMs": 1140,
          "mouthRestExpression": "smile"
        },
        "disgust": {
          "horizontalDeformationScale": 0.2
        }
      },
      // Walking-portrait blink/breathing/expressions (js/world-portrait-life.js).
      // A portrait that breathes in 2D is recomposited about six times a second;
      // one that does not shows cached faces, recomposed only when its eyes or
      // mouth change. Render Optimization settings can override these per device.
      "worldLife": {
        "enabled": true,
        "intervalS": 0.16,             // Refresh cadence of the nearest faces.
        "nearTiles": 2,                // Within this, NPC faces update every interval...
        "farTiles": 5,                 // ...out to this (capped at 5), every interval * midIntervalMul.
        "midIntervalMul": 4,
        "playerBreathing": true,       // Player portrait breathes (2D, or GPU when gpuBreathing is on).
        "breathFrames": true,          // Keep the player's finished 2D breath steps and reuse them on later breaths.
        "limitNpcBreathRange": true,   // NPCs breathe only within breathTiles (false: anywhere inside farTiles).
        "breathTiles": 2,
        "limitNpcBreathCone": true,    // ...and only inside breathConeDeg of the player's facing (false: any direction).
        "breathConeDeg": 120,
        "gpuBreathing": false          // Breathe as a vertex offset on the portrait mesh instead (js/portrait-gpu-breathing.js).
      }
    },
    "ai": {
      "pveSubmenu": {
        "label": "PvE Options",
        "defaultMode": "regular",
        "defaultMinRank": "easy",
        "defaultMaxRank": "hard",
        "rangeLabel": "Random difficulty range:",
        "rangeSeparator": "to",
        "rankOrder": ["easy", "normal", "hard", "boss"],
        "options": [
          { "id": "regular", "label": "Regular Play", "desc": "Use configured NPC difficulty." },
          { "id": "difficulty-test", "label": "NPC Difficulty Test", "desc": "Randomize each NPC difficulty in the selected range." }
        ]
      },
      "decision": {
        "readProfile": {
          "neutralBluffRate": 0.5,
          "bluffRateWeight": 0.42,
          "repeatRankCountWeight": 0.05,
          "repeatedCountWeight": 0.015,
          "repeatPressureMax": 0.18,
          "currentBluffStreakWeight": 0.09,
          "bluffStreakPressureMax": 0.22,
          "currentTruthStreakWeight": 0.05,
          "truthStreakPressureMax": 0.16,
          "challengeWinWeight": 0.08,
          "challengeWinPressureMax": 0.2,
          "challengeLossWeight": 0.05,
          "challengeLossPressureMax": 0.14,
          "snapWeight": 0.1,
          "overSuspectSnapWeight": 0.16,
          "repeatClaimBiasIncrease": 0.06,
          "claimSizeBiasFreeCards": 2,
          "claimSizeBiasWeight": 0.015,
          "truthBiasDampenMultiplier": 0.55,
          "truthBiasDecrease": 0.1,
          "bluffBiasDampenMultiplier": 0.55,
          "bluffBiasIncrease": 0.14,
          "challengeWinBiasIncrease": 0.18,
          "challengeLossBiasDecrease": 0.14,
          "quickJudgmentBiasMin": -1,
          "quickJudgmentBiasMax": 1
        },
        "challenge": {
          "cardCountSoftThreshold": 3,
          "cardCountSoftBonus": 0.1,
          "cardCountHardThreshold": 5,
          "cardCountHardBonus": 0.08,
          "lowChipThreshold": 2,
          "lowChipSuspicionAdjustment": -0.18,
          "highChipThreshold": 8,
          "highChipSuspicionAdjustment": 0.05,
          "personalitySuspicionWeight": 0.34,
          "personalityAggressionWeight": 0.08,
          "overSuspectBonus": 0.1,
          "cardCountingSuspicionWeight": 0.35,
          "cardCountingImpossibleWeight": 0.22,
          "cardCountingDeckPressureWeight": 0.08,
          "cardCountingAbundanceReliefWeight": 0.12
        },
        "delays": {
          "turnComplexityBase": 0.22,
          "turnHandSizeWeight": 0.32,
          "turnOpeningRankWeight": 0.18,
          "turnTargetRankWeight": 0.12,
          "turnFewMatchWeight": 0.15,
          "turnMatchWeight": 0.05,
          "turnOpponentWeight": 0.04,
          "turnPaceComplexityWeight": 0.7,
          "turnPaceStyleWeight": 0.3,
          "turnRandomWeight": 0.12,
          "turnCourageTempoWeight": 0.4,
          "turnAggressionTempoWeight": 0.3,
          "turnHonestyTempoWeight": 0.3,
          "challengeUncertaintyBase": 0.45,
          "challengeImpossibleOverageWeight": 0.14,
          "challengeReadCertaintyBase": 0.18,
          "challengeReadCertaintyWeight": 0.6,
          "challengeOpeningHandPressure": 0.08,
          "challengeHandPressureBase": 0.2,
          "challengeMatchPressureWeight": 0.05,
          "challengeRandomWeight": 0.08,
          "challengePaceUncertaintyWeight": 0.72,
          "challengePaceStyleWeight": 0.28,
          "challengeCourageTempoWeight": 0.46,
          "challengeSuspicionTempoWeight": 0.34,
          "challengeAggressionTempoWeight": 0.2,
          "bettingNeutralConfidence": 0.5,
          "bettingDefaultFoldFloor": 0.32,
          "bettingConfidenceGapWeight": 0.6,
          "bettingStakePressureMax": 0.25,
          "bettingStakePressureWeight": 0.03,
          "bettingCallPressureMax": 0.2,
          "bettingCallPressureWeight": 0.05,
          "bettingRandomWeight": 0.08,
          "bettingUncertaintyBase": 0.42,
          "bettingPaceUncertaintyWeight": 0.66,
          "bettingPaceStyleWeight": 0.34,
          "bettingCourageTempoWeight": 0.5,
          "bettingAggressionTempoWeight": 0.3,
          "bettingGreedTempoWeight": 0.2,
          "bettingDecisiveConfidenceGap": 0.42,
          "bettingDecisiveDelayFraction": 0.12,
          "bettingDecisiveDelayMinOffsetMs": 20
        },
        "play": {
          "naiveOpeningTruthChance": 0.82,
          "naiveOpeningBestRankChance": 0.7,
          "naiveWildTruthBaseChance": 0.38,
          "naiveWildTruthHonestyWeight": 0.18,
          "naiveBluffChanceMax": 0.92,
          "naiveBluffChanceBase": 0.42,
          "naiveBluffHonestyWeight": 0.28,
          "naiveLowHandBluffBonus": 0.18,
          "naiveBrokeBluffChance": 0.5,
          "heuristicHugeTruthCount": 5,
          "heuristicTruthBaitHonesty": 0.68,
          "heuristicTruthBaitMaxCount": 6,
          "heuristicMultiPlayMinCount": 2,
          "heuristicMultiPlayMaxCount": 4,
          "heuristicOpeningNaturalThreshold": 3,
          "heuristicOpeningNaturalChanceBase": 0.52,
          "heuristicOpeningNaturalGreedWeight": 0.22,
          "heuristicOpeningTruthfulThreshold": 3,
          "heuristicOpeningTruthfulChanceBase": 0.32,
          "heuristicOpeningTruthfulGreedWeight": 0.2,
          "heuristicSaveWildHonesty": 0.62,
          "heuristicNaturalMultiThreshold": 3,
          "heuristicNaturalMultiChanceBase": 0.42,
          "heuristicNaturalMultiGreedWeight": 0.22,
          "heuristicLowHandSize": 3,
          "heuristicHighHonestyWildThreshold": 0.74,
          "heuristicLowChipThreshold": 2,
          "heuristicMidChipThreshold": 5,
          "heuristicHighHonestyLowChipBluffBase": 0.1,
          "heuristicHighHonestyLowChipBluffWeight": 0.4,
          "heuristicHighHonestyMidChipBluffBase": 0.18,
          "heuristicHighHonestyMidChipBluffWeight": 0.45,
          "heuristicHighHonestyHighChipBluffBase": 0.28,
          "heuristicHighHonestyHighChipBluffWeight": 0.5,
          "heuristicWildUseLowHandSize": 2,
          "heuristicWildUseChanceBase": 0.18,
          "heuristicWildUseHonestyWeight": 0.38,
          "heuristicAggressiveBluffThreshold": 0.74,
          "heuristicModerateBluffThreshold": 0.52,
          "heuristicAggressiveBluffCap": 4,
          "heuristicModerateBluffCap": 3,
          "heuristicCautiousBluffCap": 2,
          "heuristicBluffExtraChanceBase": 0.4,
          "heuristicBluffExtraGreedWeight": 0.2,
          "heuristicLowHonestyThreshold": 0.32,
          "heuristicMidHonestyThreshold": 0.68,
          "heuristicLowChipBluffBase": 0.12,
          "heuristicLowChipBluffAggressionWeight": 0.45,
          "heuristicMidChipBluffBase": 0.24,
          "heuristicMidChipBluffAggressionWeight": 0.58,
          "heuristicHighChipBluffBase": 0.4,
          "heuristicHighChipBluffAggressionWeight": 0.72,
          "heuristicHighChipBluffMax": 0.95,
          "heuristicTrickyRateMax": 0.7,
          "heuristicTrickyRateBase": 0.18,
          "heuristicTrickyAggressionWeight": 0.34,
          "heuristicTrickyGreedWeight": 0.16,
          "heuristicFallbackBluffRiskMultiplier": 0.72,
          "opportunityTruthCount": 5,
          "opportunityTruthMaxCount": 6,
          "opportunityTruthClearHandAfterThreshold": 1,
          "opportunityTrapMinCount": 2,
          "opportunitySmuggleMinMovedCards": 2,
          "opportunitySmuggleMaxClaimCount": 4,
          "opportunitySmuggleLowHandAfterThreshold": 2,
          "opportunityForceLastCard": true,
          "opportunityForceNoTruthBluff": true,
          "opportunityForcePlayableTrickBone": true,
          "scoredBluffCandidateMaxCount": 4,
          "riskThresholdPressureBase": 0.5,
          "riskThresholdPressureWeight": 1.8,
          "riskReadPressureBase": 0.5,
          "riskReadPressureWeight": 1.6,
          "riskThresholdBlend": 0.72,
          "riskReadBlend": 0.28,
          "riskBluffExposureBase": 0.26,
          "riskBluffExposureMaxBonus": 0.24,
          "riskBluffExposureCardWeight": 0.06,
          "riskDifficultyNoiseMax": 0.12,
          "riskDifficultyNoiseWeight": 0.35,
          "scoreConcedeBase": 0.08,
          "scoreConcedeAffordableBonus": 0.08,
          "scoreConcedeBrokePenalty": -0.28,
          "scoreConcedeNoTruthBase": 0.28,
          "scoreConcedeNoTruthHonestyWeight": 0.18,
          "scoreConcedeTruthAvailablePenalty": -0.35,
          "scoreConcedeAggressionPenaltyWeight": 0.16,
          "scoreTruthBase": 0.62,
          "scoreTruthHonestyWeight": 0.36,
          "scoreBluffBase": 0.2,
          "scoreBluffAggressionWeight": 0.44,
          "scoreBluffGreedWeight": 0.18,
          "scoreTruthCountBase": 0.16,
          "scoreTruthCountGreedWeight": 0.06,
          "scoreBluffCountBase": 0.08,
          "scoreBluffCountAggressionWeight": 0.04,
          "scoreLowHandAfterThreshold": 2,
          "scoreLowHandAfterOpportunity": 0.35,
          "scoreClearOpportunityBase": 0.72,
          "scoreClearOpportunityGreedWeight": 0.22,
          "scoreClearOpportunityLowChipThreshold": 3,
          "scoreClearOpportunityLowChipBonus": 0.18,
          "scoreLowChipTruthThreshold": 2,
          "scoreLowChipTruthBonus": 0.14,
          "scoreHighChipBluffThreshold": 8,
          "scoreHighChipBluffBaseBonus": 0.08,
          "scoreHighChipBluffAggressionBonusWeight": 0.06,
          "scoreTruthLimitedRankBonus": 0.12,
          "scoreTruthWildLowHandAfterThreshold": 1,
          "scoreTruthWildLowHandPenalty": 0.02,
          "scoreTruthWildPenaltyBase": 0.11,
          "scoreTruthWildHonestyPenaltyWeight": 0.08,
          "scoreBluffWildPenalty": 0.2,
          "scoreTruthRiskPenaltyWeight": 0.28,
          "scoreBluffRiskPenaltyBase": 0.88,
          "scoreBluffRiskHonestyPenaltyWeight": 0.3,
          "scoreLargeBluffCountThreshold": 3,
          "scoreLargeBluffPenalty": 0.08,
          "scoreAllWildsVisibleBluffPenalty": 0.06,
          "scoreRandomBonusMax": 0.035
        },
        "foldPressure": {
          "base": 0.5,
          "challengeWinWeight": 0.06,
          "challengeWinMaxPenalty": 0.2,
          "challengeLossWeight": 0.04,
          "challengeLossMaxBonus": 0.12,
          "courageWeight": 0.32,
          "suspicionWeight": 0.12,
          "overSuspectPenalty": 0.06,
          "lowChipThreshold": 2,
          "lowChipBonus": 0.08,
          "highChipThreshold": 8,
          "highChipPenalty": 0.04,
          "stakePressureMax": 0.14,
          "stakePressureWeight": 0.05,
          "min": 0.05,
          "max": 0.95
        },
        "betting": {
          "neutralConfidence": 0.5,
          "defaultFoldFloor": 0.32,
          "bankrollBoostMax": 0.18,
          "bankrollBoostDivisor": 40,
          "couragePushWeight": 0.22,
          "randomNudgeMultiplier": 2,
          "foldFloorCourageWeight": 0.18,
          "readSuspicionWeight": 0.18,
          "challengerFoldPressureWeight": 0.45,
          "bluffStreakRaiseDriveMax": 0.12,
          "bluffStreakRaiseDriveWeight": 0.05,
          "negativeSuspicionRaisePenaltyMax": 0.14,
          "negativeSuspicionRaisePenaltyWeight": 0.2,
          "defenderTruthFoldPressureWeight": 0.34,
          "defenderTruthAggressionWeight": 0.12,
          "defenderTruthStakePressureMax": 0.12,
          "defenderTruthStakePressureWeight": 0.04,
          "defenderTruthConfidenceBonus": 0.06,
          "defenderBluffFoldPressureWeight": 0.58,
          "defenderBluffSteadinessPenaltyWeight": 0.2,
          "defenderBluffCourageWeight": 0.16,
          "defenderBluffFoldFloorBonus": 0.06,
          "confidenceMin": 0.05,
          "confidenceMax": 0.95,
          "raiseDriveMin": 0.05,
          "raiseDriveMax": 0.98,
          "foldFloorMin": 0.08,
          "foldFloorMax": 0.7,
          "raiseThresholdBase": 0.68,
          "raiseThresholdCourageWeight": 0.18,
          "hardRaiseThresholdBonus": 0.08,
          "raiseCandidateConfidenceWeight": 0.18,
          "underRaiseMistakeMultiplier": 0.75
        }
      },
      /*
       * AI difficulty ranks
       *
       * Normalized field names are game.ai.defaultDifficultyRank,
       * game.ai.difficultyRanks, game.ai.seatDifficultyRanks, and
       * game.ai.renownDisplay. The
       * normalizer ships with the rank IDs "easy", "normal", and "hard"
       * and also preserves custom entries in difficultyRanks, such as the
       * sample "boss" profile below. Unknown referenced rank IDs fall back to
       * defaultDifficultyRank, and an unknown or missing defaultDifficultyRank
       * falls back to "normal".
       *
       * defaultDifficultyRank applies to every non-human seat unless that
       * player's difficultyRank is already set or a seatDifficultyRanks entry
       * matches the seat. seatDifficultyRanks keys may be absolute seat IDs
       * ("1", "2", "3") or NPC-order aliases ("0", "npc:0",
       * "npc0", "ai:0", "ai0"). renownDisplay maps each hidden
       * difficulty rank to a visible renown level rendered in AI player seats.
       *
       * Rank profiles affect:
       * - turn choice: "easy" uses the naive playbook, "normal" uses the
       *   heuristic playbook, and "hard" uses scored candidate selection;
       * - challenge choice: challengeThreshold plus challengeThresholdModifier
       *   sets the final suspicion threshold, while cardCountingAccuracy controls
       *   how reliably an NPC tracks deck, hand, wild, and rank availability;
       *   challengeKnownCardWeight,
       *   challengeReadMemoryWeight, challengeHumanTargetBias, and
       *   challengeRandomNudgeMax shape suspicion;
       * - betting: bettingConfidenceSuspicionWeight,
       *   bettingConfidenceRandomNudgeMax, bettingFoldFloorAdjustment,
       *   bettingRaiseDriveAdjustment, bettingOpponentFoldPressureWeight,
       *   bettingRaiseScoreGate, and bettingRaiseMistakeChance shape fold/call/
       *   raise intent;
       * - delay/randomness: difficulty profile random nudge fields affect
       *   challenge and betting uncertainty; actual turn/challenge/betting wait
       *   times are controlled by game.timers.aiDecisionDelays and
       *   game.ai.decision.delays.
       *
       * Minimal override example:
       *   "defaultDifficultyRank": "hard",
       *   "seatDifficultyRanks": { "2": "easy", "3": "boss" },
       *   "difficultyRanks": {
       *     "hard": { "challengeThresholdModifier": -0.04 },
       *     "boss": { "extends": "hard", "challengeThresholdModifier": -0.08 }
       *   }
       */
      "challengeThreshold": 0.52,
      "challengeRandomNudgeMax": 0.16,
      "cardCountingAccuracy": 0.65,
      "bettingConfidenceSuspicionWeight": 0.55,
      "defaultDifficultyRank": "normal",
      "difficultyRanks": {
        "easy": {
          "challengeThreshold": 0.64,
          "challengeRandomNudgeMax": 0.22,
          "cardCountingAccuracy": 0.35,
          "bettingConfidenceSuspicionWeight": 0.42
        },
        "normal": {
          "challengeThreshold": 0.52,
          "challengeRandomNudgeMax": 0.16,
          "cardCountingAccuracy": 0.65,
          "bettingConfidenceSuspicionWeight": 0.55
        },
        "hard": {
          "challengeThreshold": 0.44,
          "challengeRandomNudgeMax": 0.08,
          "cardCountingAccuracy": 0.9,
          "bettingConfidenceSuspicionWeight": 0.68
        },
        "boss": {
          "extends": "hard",
          "challengeThresholdModifier": -0.08,
          "challengeRandomNudgeMax": 0.035,
          "challengeKnownCardWeight": 0.38,
          "challengeReadMemoryWeight": 1.45,
          "challengeHumanTargetBias": 0.14,
          "bettingConfidenceSuspicionWeight": 0.82,
          "bettingConfidenceRandomNudgeMax": 0.015,
          "bettingFoldFloorAdjustment": 0.04,
          "bettingRaiseDriveAdjustment": -0.035,
          "bettingOpponentFoldPressureWeight": 1.35,
          "bettingRaiseScoreGate": 0.14,
          "bettingRaiseMistakeChance": 0
        }
      },
      "renownDisplay": {
        "enabled": true,
        "separator": " · ",
        "fallbackLabel": "Renown",
        "levels": {
          "easy": {
            "label": "Renown I",
            "title": "Greenhorn",
            "ariaLabel": "AI difficulty: Renown I, Greenhorn"
          },
          "normal": {
            "label": "Renown II",
            "title": "Seasoned",
            "ariaLabel": "AI difficulty: Renown II, Seasoned"
          },
          "hard": {
            "label": "Renown III",
            "title": "Notorious",
            "ariaLabel": "AI difficulty: Renown III, Notorious"
          },
          "boss": {
            "label": "Renown IV",
            "title": "Bone Boss",
            "ariaLabel": "AI difficulty: Renown IV, Bone Boss"
          }
        }
      },
      "seatDifficultyRanks": {
        "1": "normal",
        "2": "normal",
        "3": "normal"
      },
      "bossEncounters": [
        {
          "boss": {
            "name": "Rotfang",
            "difficultyRank": "boss",
            "appearance": {
              "speciesId": "mao-ao",
              "gender": "male",
              "cosmetics": {
                "hairFront": "appearance::Mao-ao_M::mao-ao_tuft",
                "hairBack": "appearance::Mao-ao_M::mao-ao_long_ponytail",
                "eyes": "appearance::Mao-ao_M::mao-ao_circled_eyes",
                "facialHair": "appearance::Mao-ao_M::mao-ao_wildbeard"
              },
              "bodyColors": {
                "A": { "h": 30, "s": -0.6, "v": -0.15 },
                "B": { "h": -70, "s": -0.8, "v": -0.55 },
                "C": { "h": 30, "s": -0.5499999999999999, "v": 0.03 }
              }
            },
            "equippedCosmetics": [
              "appearance::hat::basic_headband",
              "tankan_bodywrap"
            ],
            "appliedDyes": {
              "HOOD": "dye:CLOTH:deep_green",
              "HOOD_B": "dye:CLOTH:deep_green_blue",
              "CLOTH": "dye:CLOTH:shadow_red",
              "HAT": "dye:CLOTH:deep_blue"
            },
            "trickBoneLoadout": ["trap", "trap", "trap", "smuggle", "smuggle", "smuggle"]
          },
          "ads": [
            { "name": null, "difficultyRank": "easy" },
            { "name": null, "difficultyRank": "easy" }
          ]
        }
      ]
    },
    "tutorial": {
      "ringPadPx": 9,
      "minVisibleAreaRatio": 0.55,
      "panelEdgePaddingPx": 20
    },
    "layout": {
      "mode": "authored",
      "animation": {
        "baseDurationMs": 160,
        "fadeInSpeed": 3.4,
        "fadeOutSpeed": 3.0,
        "cardCloneLayering": {
          "belowLightingZIndex": 1,
          "aboveLightingZIndex": 9999,
          "sidebarBoundarySelector": "#aiSidebar"
        }
      },
      "punishBoneSpin": {
        "spinDurationMs": 720,
        "reducedMotionSpinDurationMs": 7200,
        "rotationTurns": 1,
        "blurPx": 1.4,
        "scaleXMin": 0.56,
        "shadowBlurPx": 12
      },
      "viewport": {
        "widthPx": 1920,
        "heightPx": 1080
      },
      "diagnostics": {
        "renderedScreenSpaceParity": {
          "maxAbsDx": 0.5,
          "maxAbsDy": 0.5,
          "maxAbsDw": 0.5,
          "maxAbsDh": 0.5,
          "maxElementMagnitude": 3,
          "maxGroupAverageMagnitude": 2,
          "maxGroupMagnitude": 5,
          "requireTransformMatchFor": ["avatars", "claim avatars"],
          "requireTransformMatchForSelectors": ["avatar-*", "claim-avatar-*", "claim-text-*"],
          "transformMismatchPolicy": "warn"
        }
      },
      "authored": {
        "enabled": true,
        "designWidthPx": 1600,
        "designHeightPx": 900,
        "scaleMode": "contain",
        "boxes": {
          "topbar":         { "x": -2,   "y": 11,  "width": 1123, "height": 106 },
        "sidebar":        { "x": 1354, "y": 14,  "width": 251,  "height": 681 },
          "humanSeat":      { "x": 1260, "y": 701, "width": 373,  "height": 187 },
          "hand":           { "x": 469,  "y": 701, "width": 508,  "height": 199 },
          "log":            { "x": 7,   "y": 680, "width": 477, "height": 220  },
          "turnSpotlight":  { "x": 1122, "y": 12,  "width": 230,  "height": 200 },
          "claimCluster":   { "x": 187,  "y": 290, "width": 1037, "height": 275 },
          "challengePrompt":{ "x": 960,  "y": 760, "width": 280,  "height": 140 }
        },
        "subOffsets": {
          "betting-left-contribution-anchor": { "dx": 260, "dy": 150 },
          "betting-tier-buttons": { "dx": 8, "dy": 4 },
          "betting-right-contribution-anchor": { "dx": -260, "dy": 150 },
          "betting-choice-anchor": { "dx": -385, "dy": -40 },
          "claim-pool-pile": { "dx": -200, "dy": -100 }
        },
        "subSizes": {
          "betting-right-contribution-anchor": { "width": 92, "height": 114 },
          "betting-left-contribution-anchor": { "width": 92, "height": 114 }
        }
      },
      "cards": {
        "baseScale": 0.75,
        "stationaryScreenSpacePx": {
          "width": 43,
          "height": 82,
          "referenceWidthPx": 86
        },
        "deckPlaceholderPx": {
          "stackWidth": 136,
          "stackHeight": 192,
          "labelGap": 10,
          "referenceCardWidthPx": 58,
          "cards": [
            { "left": 32, "top": 24, "width": 116, "height": 168, "opacity": 0.55, "brightness": 0.82 },
            { "left": 18, "top": 12, "width": 116, "height": 168, "opacity": 0.75, "brightness": 0.9 },
            { "left": 4, "top": 0, "width": 116, "height": 168, "opacity": 1, "brightness": 1 }
          ]
        }
      },
      "sizing": {
        "sidebarWidthFrac": 0.15,
        "sidebarWidthPx": 280,
        "appGapPx": 8,
        "appPaddingPx": 8,
        "seatAvatarPx": 108,
        "humanSeatAvatarPx": 204,
        "cinematicAvatarPx": 132,
        "handCardMinWidthPx": 86,
        "handCardMaxWidthPx": 86,
        "handCardMinHeightPx": 164,
        "handCardMaxHeightPx": 164,
        "handCardGapMinPx": 6,
        "handCardGapMaxPx": 6,
        "eventLogMaxHeightPx": 78,
        "controlsPaddingYpx": 12,
        "controlsPaddingXpx": 12,
        "controlsGapPx": 10,
        "handWrapPaddingYpx": 8,
        "handWrapPaddingXpx": 12,
        "handWrapGapPx": 6,
        "handRailGapPx": 8,
        "handSelectedLiftPx": 12,
        "handCardArtVisualCenterOffsetPx": 4,
        "handCardContainerWidthOffsetPx": 4,
        "handCardLabelInsetLeftPx": 2,
        "handCardLabelInsetBottomPx": 2,
        "eventLogPaddingYpx": 8,
        "eventLogPaddingXpx": 12,
        "eventLogGapPx": 6,
        "logItemPaddingYpx": 9,
        "logItemPaddingXpx": 10,
        "seatInfoPaddingYpx": 6,
        "seatInfoPaddingXpx": 8,
        "challengePanePaddingYpx": 8,
        "challengePanePaddingXpx": 10
      },
      "seats": {
        "responsiveScale": {
          "enabled": true,
          "minScale": 0.56,
          "maxScale": 1,
          "sidebarReferenceWidthPx": 251,
          "sidebarReferenceHeightPx": 681,
          "sidebarReferenceSeatCount": 3,
          "humanReferenceWidthPx": 373,
          "humanReferenceHeightPx": 187
        },
        "typography": {
          "nameFontRem": 1.56,
          "metaFontRem": 0.68,
          "statusFontRem": 0.68,
          "titleFontRem": 0.95,
          "letterSpacingEm": 0.10,
          "lineHeight": 1.25
        },
        "spacing": {
          "sidebarGapPx": 8,
          "seatGapPx": 8,
          "seatPaddingPx": 9,
          "seatMetaMarginTopPx": 4,
          "seatStatusMarginTopPx": 6,
          "handPreviewGapPx": 2,
          "handPreviewMarginTopPx": 5,
          "handPreviewCardWidthPx": 10,
          "titlePaddingTopScale": 0.67,
          "titlePaddingXScale": 1.11,
          "titlePaddingBottomScale": 0.22,
          "humanPaddingScale": 1.33,
          "humanGapScale": 1.25,
          "avatarMaxWidthPct": 52
        }
      },
      "hand": {
        "desiredHeightFrac": 0.2,
        "desiredWidthFrac": 0.5,
        "heightScale": 0.5,
        "minHeightPx": 160,
        "maxHeightPx": 360,
        "visible": true,
        "panel": {
          "background": "transparent",
          "border": "0",
          "outline": "none",
          "shadow": "none"
        },
        "forceAllVisible": true,
        "compact": {
          "enabled": true,
          "cardMinWidthPx": 64,
          "cardGapPx": 6,
          "cardMinHeightPx": 128
        }
      },
      "tableView": {
        "desiredHeightFrac": 0.58,
        "minDominanceFrac": 0.56,
        "minHeightPx": 260,
        "maxHeightPx": 680,
        "cardVisualMode": "faceDown",
        "turnSpotlight": {
          "embedded": true,
          "pinCorner": "top-right",
          "offsetXPx": 10,
          "offsetYPx": 10
        },
        "visualFit": {
          "tableCardContainerScale": 1.25,
          "tableCardContentScale": 1,
          "claimAvatarSizePx": 270,
          "claimAvatarZoomScale": 1.2,
          "claimAvatarBorderRadiusPx": 12,
          "claimAvatarBorderColor": "transparent",
          "claimAvatarBackground": "transparent",
          "claimAvatarFirstNameOffsetPx": 26,
          "claimAvatarFirstNameFontRem": 1.34,
          "avatarAdditiveZoomScale": 1.2,
          "claimAvatarOverlayZIndex": 9990
        },
        "cinematic": {
          "enabled": true,
          "showEffects": true,
          "showAvatars": false,
          "playerInfoOffsetPx": 12,
          "playerInfoFontRem": 1.05,
          "claimTitleOffsetYPx": -150,
          "betControlsOffsetYPx": 150,
          "claimTitleScale": 1.5,
          "betActionBurstFontRem": 2,
          "betActionBurstDurationSec": 2.1,
          "liarBurstFontRem": 3.2,
          "liarBurstDurationSec": 3.2,
          "liarBurstEndYPct": -180,
          "liarBurstOffsetXPx": -232,
          "betActionBurstClampInsetPx": 24,
          "revealDurationMs": 4200,
          "foldDurationMs": 2600,
          "tankanColumns": {
            "enabled": true,
            "fallbackAvatarHalfWidthPx": 132,
            "fallbackAvatarCenterOffsetYPx": 100,
            "edgeInsetPx": 10,
            "minGapPx": 16,
            "gapWidthRatio": 0.015,
            "fontSize": "clamp(1.4rem, 3vw, 3.2rem)",
            "letterSpacing": "0.08em",
            "color": "var(--accent-2)",
            "textShadow": "0 2px 8px rgba(0,0,0,0.72)",
            "initialOpacity": 0,
            "opacity": 0.92,
            "animationEnabled": true,
            "animation": "cinTankanRise 260ms ease-out both",
            "riseOffset": "12px",
            "zIndex": 10012
          }
        }
      },
      "regions": {
        "actionFocus": {
          "enabled": false,
          "replaceWithFloatingClaimCluster": true
        },
        "turnSpotlight": {
          "enabled": true,
          "mustStayVisible": true,
          "avatarSizePx": 180,
          "nameBarBelowAvatar": true
        },
        "contextBox": {
          "enabled": true,
          "sharedDeclareAndChallengeSlot": true,
          "mustStayVisible": true
        },
        "log": {
          "enabled": true
        }
      },
      "claimCluster": {
        "enabled": true,
        "anchor": "tableView",
        "scaleAsOne": true,
        "preserveRelativePositions": true,
        "mustStayVisible": true,
        "transparentShells": true,
        "geometry": {
          "centerXPct": 0.5,
          "centerYPct": 0.5,
          "widthPctOfTableView": 1.0,
          "heightPctOfTableView": 1.0
        },
        "elements": {
          "claimRankBox": {
            "xPct": 0.5,
            "yPct": 0.115385,
            "wPct": 0.0625,
            "hPct": 0.230769
          },
          "claimHandBar": {
            "xPct": 0.5,
            "yPct": 0.538462,
            "wPct": 0.5,
            "hPct": 0.461538
          },
          "actorAvatarFloat": {
            "xPct": 0.0625,
            "yPct": 0.538462,
            "wPct": 0.125,
            "hPct": 0.461538
          },
          "reactorAvatarFloat": {
            "xPct": 0.9375,
            "yPct": 0.538462,
            "wPct": 0.125,
            "hPct": 0.461538
          },
          "claimTimesBoxLeft": {
            "xPct": 0.1875,
            "yPct": 0.538462,
            "wPct": 0.041667,
            "hPct": 0.153846
          },
          "claimCountBoxLeft": {
            "xPct": 0.1875,
            "yPct": 0.846154,
            "wPct": 0.083333,
            "hPct": 0.307692
          },
          "claimTimesBoxRight": {
            "xPct": 0.8125,
            "yPct": 0.538462,
            "wPct": 0.041667,
            "hPct": 0.153846
          },
          "claimCountBoxRight": {
            "xPct": 0.8125,
            "yPct": 0.846154,
            "wPct": 0.083333,
            "hPct": 0.307692
          },
          "cinematicPane": {
            "xPct": 0.5,
            "yPct": 0.66,
            "wPct": 0.5,
            "hPct": 0.28
          }
        }
      },
      "shells": {
        "transparentFloatingBoxes": true,
        "disablePanelChromeForFloatingBoxes": true
      },
      "controlsToHandRelationship": "below",
      "actionColumn": {
        "heightScale": 0.25
      },
      "controls": {
        "heightScale": 0.5
      },
      "betting": {
        "titleOffsetY": "-80%",
        "choiceOffsetY": "115%",
        "leftSlotOffsetX": "260px",
        "leftSlotOffsetY": "150px",
        "rightSlotOffsetX": "-260px",
        "rightSlotOffsetY": "150px",
        "coinButtonSize": "clamp(58px, 8.6vw, 86px)",
        "contributionCoinSize": "clamp(48px, 6.7vw, 72px)",
        "tierGap": "clamp(10px, 2.2vw, 20px)"
      },
      "allowChallengeOverflow": true,
      "background": {
        "tabletopImageSrc": "./docs/assets/hud/tabletop.png"
      },
      "lighting": {
        "flame": {
          "enabled": false,
          "xPct": 0.5,
          "yPct": 0.14,
          "coreAlpha": 0.4,
          "midAlpha": 0.27,
          "farAlpha": 0.14,
          "flickerSeconds": 2.9
        },
        "cardShadow": {
          "offsetXPx": 1.5,
          "offsetYPx": 9,
          "blurPx": 12,
          "spreadPx": -2,
          "alpha": 0.34,
          "contactAlpha": 0.2
        },
        "candlelight": {
          "radiusRefPx": 1200,
          "sources": [
            {
              "xPct": 0.0317708333,
              "yPct": 0.3333333333,
              "intensity": 0.77,
              "radiusMultiplier": 1,
              "flickerSpeed": 4.17,
              "turbulence": 1
            },
            {
              "xPct": 1.18,
              "yPct": 0.3333333333,
              "intensity": 0.77,
              "radiusMultiplier": 1,
              "flickerSpeed": 4.17,
              "turbulence": 1
            }
          ],
          "backlitAlphaDefault": 0.14,
          "thevmenuOpacity": 0.35,
          "thevmenuLayerZIndex": 2147483646,
          "backlitBlurDefault": 0,
          "masking": {
            "gatherCadenceMs": 100,
            "debugImmuneMasks": false,
            "textMaskPaddingPx": 1
          },
          "selectorDefaults": {
            "#aiSidebar": { "backlit": false, "immune": false },
            ".humanSeatZone": { "backlit": false, "immune": false },
            ".turnSpotlight": { "backlit": false, "immune": false },
            ".seatAvatarBox": { "backlit": false, "immune": false },
            ".turnSpotlightAvatar": { "backlit": false, "immune": false },
            ".cin-avatar": { "backlit": false, "immune": false },
            ".seatName": { "backlit": false, "immune": false },
            ".seatMeta": { "backlit": false, "immune": false },
            ".seatStatus": { "backlit": false, "immune": false },
            ".turnSpotlightNameBar": { "backlit": false, "immune": false },
            ".cin-name": { "backlit": false, "immune": false },
            "[data-stake-left-contribution-anchor]": { "backlit": false, "immune": false },
            "[data-stake-right-contribution-anchor]": { "backlit": false, "immune": false },
            "[data-stake-betting-choice-anchor]": { "backlit": false, "immune": false },
            ".stakeTierBtnRow": { "backlit": true, "immune": false },
            ".handWrap": { "backlit": false, "immune": false }
          },
          "selectorGroups": {
            "backlit": {
              "container": ["#aiSidebar", ".humanSeatZone", ".turnSpotlight"],
              "avatar": [".seatAvatarBox", ".turnSpotlightAvatar", ".cin-avatar"],
              "text": [".seatName", ".seatMeta", ".seatChipBadge", ".seatChipBadgeIcon", ".seatStatus", ".turnSpotlightNameBar", ".cin-name"],
              "sub": ["[data-stake-left-contribution-anchor]", "[data-stake-right-contribution-anchor]", "[data-stake-betting-choice-anchor]", ".stakeTierBtnRow"]
            },
            "immuneCapable": {
              "container": ["#aiSidebar", ".humanSeatZone", ".turnSpotlight"],
              "avatar": [".seatAvatarBox", ".turnSpotlightAvatar", ".cin-avatar"],
              "text": [".seatName", ".seatMeta", ".seatChipBadge", ".seatChipBadgeIcon", ".seatStatus", ".turnSpotlightNameBar", ".cin-name"],
              "sub": ["[data-stake-left-contribution-anchor]", "[data-stake-right-contribution-anchor]", "[data-stake-betting-choice-anchor]", ".stakeTierBtnRow"]
            }
          },
          "projectionMappings": {
            "sidebar": {
              "container": ["#aiSidebar"],
              "avatar": ["#aiSidebar .seatAvatarBox"],
              "text": ["#aiSidebar .seatName", "#aiSidebar .seatMeta", "#aiSidebar .seatChipBadge", "#aiSidebar .seatChipBadgeIcon", "#aiSidebar .seatStatus"]
            },
            "human-seat-zone": {
              "container": [".humanSeatZone"],
              "avatar": [".humanSeatZone .seatAvatarBox"],
              "text": [".humanSeatZone .seatName", ".humanSeatZone .seatMeta", ".humanSeatZone .seatChipBadge", ".humanSeatZone .seatChipBadgeIcon", ".humanSeatZone .seatStatus"]
            },
            "turn-spotlight": {
              "container": [".turnSpotlight"],
              "avatar": [".turnSpotlightAvatar"],
              "text": [".turnSpotlightNameBar", ".cin-name"]
            },
            "betting-left-contribution-anchor": {
              "sub": ["[data-stake-left-contribution-anchor]"]
            },
            "betting-right-contribution-anchor": {
              "sub": ["[data-stake-right-contribution-anchor]"]
            },
            "betting-choice-anchor": {
              "sub": ["[data-stake-betting-choice-anchor]"]
            },
            "betting-tier-buttons": {
              "sub": [".stakeTierBtnRow"]
            },
            "avatar-*": {
              "sub": ["[data-proj-id=\"{projId}\"]"]
            }
          },
          "targets": {
            "backlit": {
              "container": ["#aiSidebar", ".humanSeatZone", ".turnSpotlight"],
              "avatar": [".seatAvatarBox", ".turnSpotlightAvatar", ".cin-avatar"],
              "text": [".seatName", ".seatMeta", ".seatChipBadge", ".seatChipBadgeIcon", ".seatStatus", ".turnSpotlightNameBar", ".cin-name"],
              "sub": ["[data-stake-left-contribution-anchor]", "[data-stake-right-contribution-anchor]", "[data-stake-betting-choice-anchor]", ".stakeTierBtnRow"]
            },
            "immuneCapable": {
              "container": ["#aiSidebar", ".humanSeatZone", ".turnSpotlight"],
              "avatar": [".seatAvatarBox", ".turnSpotlightAvatar", ".cin-avatar"],
              "text": [".seatName", ".seatMeta", ".seatChipBadge", ".seatChipBadgeIcon", ".seatStatus", ".turnSpotlightNameBar", ".cin-name"],
              "sub": ["[data-stake-left-contribution-anchor]", "[data-stake-right-contribution-anchor]", "[data-stake-betting-choice-anchor]", ".stakeTierBtnRow"]
            }
          },
          "projectionRoles": {
            "sidebar": {
              "container": ["#aiSidebar"],
              "avatar": ["#aiSidebar .seatAvatarBox"],
              "text": ["#aiSidebar .seatName", "#aiSidebar .seatMeta", "#aiSidebar .seatChipBadge", "#aiSidebar .seatChipBadgeIcon", "#aiSidebar .seatStatus"]
            },
            "human-seat-zone": {
              "container": [".humanSeatZone"],
              "avatar": [".humanSeatZone .seatAvatarBox"],
              "text": [".humanSeatZone .seatName", ".humanSeatZone .seatMeta", ".humanSeatZone .seatChipBadge", ".humanSeatZone .seatChipBadgeIcon", ".humanSeatZone .seatStatus"]
            },
            "turn-spotlight": {
              "container": [".turnSpotlight"],
              "avatar": [".turnSpotlightAvatar"],
              "text": [".turnSpotlightNameBar", ".cin-name"]
            },
            "betting-left-contribution-anchor": {
              "sub": ["[data-stake-left-contribution-anchor]"]
            },
            "betting-right-contribution-anchor": {
              "sub": ["[data-stake-right-contribution-anchor]"]
            },
            "betting-choice-anchor": {
              "sub": ["[data-stake-betting-choice-anchor]"]
            },
            "betting-tier-buttons": {
              "sub": [".stakeTierBtnRow"]
            },
            "avatar-*": {
              "sub": ["[data-proj-id=\"{projId}\"]"]
            }
          }
        }
      },
      "layerManager": {
        "enabled": true,
        "hostZIndex": 45,
        "defaultPreserveSpace": true,
        "normalizePromotedElementBox": true,
        "useVisualPortalRectSelectors": [".claimClusterTextAnchor"],
        "preservePromotionTransformSelectors": [
          ".seatAvatarBox",
          ".turnSpotlightAvatar",
          ".cin-avatar",
          ".claimClusterTextAnchor",
          ".claimAvatarNameTag",
          ".claimAvatarCinRole",
          ".claimAvatarCinName",
          ".claimAvatarCinTags"
        ],
        "disablePreservePromotionTransformSelectors": [],
        "transformSensitiveMarkerAttributes": [
          "id",
          "class",
          "data-proj-id",
          "data-ui-role",
          "data-node-type",
          "data-cinematic"
        ],
        "transformSensitiveMarkerTerms": [
          "avatar",
          "portrait",
          "cinematic",
          "cutscene"
        ],
        "preservePromotionTransformProjectIds": [
          "avatar-human"
        ],
        "preservePromotionTransformProjectIdPrefixes": [
          "avatar-",
          "claim-avatar-"
        ],
        "preservePromotionTransformProjectIdContainsRules": [
          {
            "prefix": "claim-",
            "contains": [
              "anchor",
              "text"
            ]
          }
        ],
        "typographyBaselineRootSelector": "#app",
        "typographyBaselineFields": [
          "font-size",
          "line-height",
          "font-family",
          "letter-spacing",
          "font-weight"
        ],
        "promotedTextMetricFields": [
          "font-size",
          "line-height",
          "font-family",
          "font-weight",
          "letter-spacing",
          "text-align",
          "white-space",
          "max-width",
          "box-sizing",
          "padding-top",
          "padding-right",
          "padding-bottom",
          "padding-left"
        ],
        "promotedTextMetricAssignmentIds": [
          "ui-text-over-lighting"
        ],
        "normalizeBoxGuard": {
          "allowlistSelectors": [
            "*"
          ],
          "denylistSelectors": [
            ".challengePromptInfo",
            ".cin-name",
            ".cin-action-burst",
            ".claimAvatarNameTag",
            ".claimAvatarCinRole",
             ".claimAvatarCinName",
             ".claimAvatarCinTags",
             ".seatName",
             ".seatMeta",
             ".seatChipBadge",
             ".seatChipBadgeIcon",
             ".seatSeed",
             ".seatTags",
             ".seatCoinRow",
             ".seatStatus",
             ".seatHandPreview",
             ".seatTrickLoadoutInfo",
             ".seatTrickLoadoutInfoItem",
             ".seatTrickLoadoutGlyph",
            ".seatTrickLoadoutMultiplyGlyph",
            ".turnSpotlightNameBar",
            ".cin-result-copy",
            ".cinematic-vs-line",
            ".actorAvatarFloat",
            ".reactorAvatarFloat"
          ],
          "marginReset": {
            "allowlistSelectors": [
              "*"
            ],
            "denylistSelectors": [
              ".challengePromptInfo",
              ".cin-name",
              ".cin-action-burst",
              ".claimAvatarNameTag",
              ".claimAvatarCinRole",
               ".claimAvatarCinName",
               ".claimAvatarCinTags",
               ".seatName",
               ".seatMeta",
               ".seatChipBadge",
               ".seatChipBadgeIcon",
               ".seatSeed",
               ".seatTags",
               ".seatCoinRow",
               ".seatStatus",
               ".seatHandPreview",
               ".seatTrickLoadoutInfo",
               ".seatTrickLoadoutInfoItem",
               ".seatTrickLoadoutGlyph",
              ".seatTrickLoadoutMultiplyGlyph",
              ".turnSpotlightNameBar",
              ".cin-result-copy",
              ".cinematic-vs-line",
              ".actorAvatarFloat",
              ".reactorAvatarFloat"
            ]
          },
          "fillSize": {
            "allowlistSelectors": [
              "*"
            ],
            "denylistSelectors": [
              ".challengePromptInfo",
              ".cin-name",
              ".cin-action-burst",
              ".claimAvatarNameTag",
              ".claimAvatarCinRole",
               ".claimAvatarCinName",
               ".claimAvatarCinTags",
               ".seatName",
               ".seatMeta",
               ".seatChipBadge",
               ".seatChipBadgeIcon",
               ".seatSeed",
               ".seatTags",
               ".seatCoinRow",
               ".seatStatus",
               ".seatHandPreview",
               ".seatTrickLoadoutInfo",
               ".seatTrickLoadoutInfoItem",
               ".seatTrickLoadoutGlyph",
              ".seatTrickLoadoutMultiplyGlyph",
              ".turnSpotlightNameBar",
              ".cin-result-copy",
              ".cinematic-vs-line",
              ".actorAvatarFloat",
              ".reactorAvatarFloat"
            ]
          }
        },
        "placementMode": "authored-space",
        "placementCoordinateSpace": "app",
        "roundToPixels": false,
        "portalScaleStrategy": "portal-transform",
        "updateOnScroll": true,
        "screenSpaceUseFixed": true,
        "screenSpaceRoundToPixels": false,
        "promoteByRootSelectors": [
          "#aiSidebar",
          ".humanSeatZone",
          ".claimCluster",
          ".stakeVisualPanel",
          ".challengePromptPane"
        ],
        "excludeDescendantSelectors": [
          ".seatName",
          ".seatMeta",
          ".seatChipBadge",
          ".seatChipBadgeIcon",
          ".seatSeed",
          ".seatTags",
          ".seatCoinRow",
          ".seatStatus",
          ".seatHandPreview",
          ".seatTrickLoadoutInfo",
          ".seatTrickLoadoutInfoItem",
          ".seatTrickLoadoutGlyph",
          ".seatTrickLoadoutMultiplyGlyph",
          ".seatAvatarBox",
          ".claimAvatarNameTag",
          ".claimAvatarCinRole",
          ".claimAvatarCinName",
          ".claimAvatarCinTags"
        ],
        "layerOrder": [
          "above-lighting-shell",
          "above-lighting-content"
        ],
        "assignments": [
          {
            "id": "ui-text-over-lighting",
            "layer": "above-lighting-content",
            "selectors": [
              ".seatName",
              ".seatMeta",
              ".seatChipBadge",
              ".seatChipBadgeIcon",
              ".seatSeed",
              ".seatTags",
              ".seatCoinRow",
              ".seatStatus",
              ".seatHandPreview",
              ".seatTrickLoadoutInfo",
              ".seatTrickLoadoutInfoItem",
              ".seatTrickLoadoutGlyph",
              ".seatTrickLoadoutMultiplyGlyph",
              ".turnSpotlightNameBar",
              ".cin-name",
              ".cin-action-burst",
              ".tiny",
              ".sectionTitle",
              ".chip",
              ".logItem",
              ".challengePromptInfo",
              ".stakeVisualHeader",
              ".stakeSlotLabel",
              ".stakeSlotValue",
              ".bettingStatusTitle",
              ".bettingStatusLine",
              ".claimAvatarNameTag",
              ".claimAvatarCinRole",
              ".claimAvatarCinName",
              ".claimAvatarCinTags",
              ".claimClusterTextAnchor",
              ".trickDeckInfo",
              ".trickDeckInfoItem",
              ".trickDeckInfoGlyph",
              ".trickDeckInfoMultiplyGlyph",
              ".cinematic-vs-line",
              ".cin-result-copy"
            ],
            "preserveSpace": true
          },
          {
            "id": "ui-avatars-over-lighting",
            "layer": "above-lighting-content",
            "selectors": [".seatAvatarBox", ".turnSpotlightAvatar", ".cin-avatar"],
            "preserveSpace": true,
            "keepOriginal": true,
            "promotedOpacity": 0.72
          },
          {
            "id": "ui-shell-over-lighting",
            "layer": "above-lighting-shell",
            "selectors": [],
            "preserveSpace": true
          }
        ]
      },
      "fitter": {
        "enabled": true,
        "reflowDebounceMs": 90,
        "overflowTolerancePx": 1,
        "minReadableFontScale": 0.72,
        "stages": [
          {
            "fontScale": 0.96,
            "imageScale": 0.95,
            "gapScale": 0.94
          },
          {
            "fontScale": 0.92,
            "imageScale": 0.9,
            "gapScale": 0.88
          },
          {
            "fontScale": 0.88,
            "imageScale": 0.86,
            "gapScale": 0.82
          },
          {
            "fontScale": 0.84,
            "imageScale": 0.82,
            "gapScale": 0.76
          },
          {
            "fontScale": 0.8,
            "imageScale": 0.78,
            "gapScale": 0.7
          },
          {
            "fontScale": 0.76,
            "imageScale": 0.74,
            "gapScale": 0.64
          }
        ],
        "targets": {
          "tableView": {
            "selector": ".tableView",
            "containmentSelector": ".tableViewCards",
            "maxStage": 4,
            "minReadableFontScale": 0.8
          },
          "actionFocus": {
            "selector": ".actionFocus",
            "containmentSelector": ".actionFocusMain",
            "maxStage": 6,
            "minReadableFontScale": 0.72
          },
          "actionColumn": {
            "selector": ".actionColumn",
            "maxStage": 4,
            "minReadableFontScale": 0.76
          },
          "contextBox": {
            "selector": ".contextBox",
            "maxStage": 5,
            "minReadableFontScale": 0.74
          },
          "turnSpotlight": {
            "selector": ".turnSpotlight",
            "maxStage": 5,
            "minReadableFontScale": 0.74
          },
          "claimCluster": {
            "selector": ".claimCluster",
            "maxStage": 4,
            "minReadableFontScale": 0.72
          },
          "sidebarSeats": {
            "selector": "#aiSidebar",
            "maxStage": 6,
            "minReadableFontScale": 0.72
          },
          "handCards": {
            "selector": ".handWrap",
            "containmentSelector": ".handScroll",
            "maxStage": 6,
            "minReadableFontScale": 0.76
          },
          "logs": {
            "selector": ".eventLog",
            "maxStage": 4,
            "minReadableFontScale": 0.78
          },
          "controls": {
            "selector": ".controls",
            "maxStage": 6,
            "minReadableFontScale": 0.78
          }
        },
        "overlap": {
          "enabled": true,
          "tolerancePx": 0,
          "criticalRegions": {
            "tableView": ".tableView",
            "controls": ".controls",
            "hand": ".handWrap",
            "actionColumn": ".actionColumn",
            "contextBox": ".contextBox",
            "log": ".eventLog",
            "sidebar": "#aiSidebar",
            "turnSpotlight": ".turnSpotlight",
            "claimCluster": ".claimCluster",
            "challenge": "#challengePromptPane"
          },
          "collapseOrder": [],
          "preserveRegions": [
            "tableView",
            "controls",
            "sidebar",
            "turnSpotlight",
            "claimCluster",
            "contextBox"
          ],
          "minContainerScale": 0.7,
          "containerScaleStep": 0.02
        }
      },
      "projectionMapping": {
        "debug": {
          "editButtonLabel": "Edit",
          "editButtonTitle": "Enable map editing: move and resize authored layout boxes or sub-elements.",
          "editButtonRightPx": 224,
          "debugStatus": "Map debug mode: touch an outlined element to read its name; enable Edit to move or resize.",
          "editStatus": "Map edit mode: drag overlays to move; use corner handles to resize.",
          "generationColors": [
            { "name": "red", "color": "rgba(255, 64, 64, 0.95)" },
            { "name": "orange", "color": "rgba(255, 148, 54, 0.95)" },
            { "name": "yellow", "color": "rgba(255, 232, 82, 0.95)" },
            { "name": "green", "color": "rgba(76, 220, 112, 0.95)" },
            { "name": "blue", "color": "rgba(84, 174, 255, 0.95)" },
            { "name": "indigo", "color": "rgba(106, 112, 255, 0.95)" },
            { "name": "violet", "color": "rgba(194, 96, 255, 0.95)" }
          ]
        },
        "editor": {
          "step": 0.01,
          "panelTitle": "Projection Vars",
          "transformsExportButtonLabel": "Toggle + Export Screen Space",
          "transformsExportButtonTitle": "Toggle preview mode, then copy literal screen-space rectangles and transforms for the active mode.",
          "sliderClamp": {
            "multiplierMin": 0,
            "multiplierMax": 5,
            "absoluteMin": -2000,
            "absoluteMax": 2000
          },
          "multiplierVarHints": [
            "scale",
            "frac",
            "ratio",
            "multiplier"
          ],
          "sizePositionVarHints": [
            "width",
            "height",
            "size",
            "scale",
            "gap",
            "padding",
            "min",
            "max",
            "offset",
            "top",
            "right",
            "bottom",
            "left",
            "x",
            "y",
            "row",
            "column",
            "frac",
            "avatar",
            "card"
          ]
        },
        "sharedVars": [
          "--layout-challenge-font-scale",
          "--layout-challenge-image-scale",
          "--layout-challenge-gap-scale",
          "--layout-fit-font-scale",
          "--layout-fit-image-scale",
          "--layout-fit-gap-scale"
        ],
        "varsByProjId": {
          "topbar": [
            "--layout-app-gap",
            "--layout-app-padding"
          ],
          "sidebar": [
            "--layout-sidebar-width",
            "--layout-sidebar-content-scale",
            "--layout-seat-avatar-size"
          ],
          "seat-*": [
            "--layout-seat-avatar-size",
            "--layout-sidebar-content-scale"
          ],
          "avatar-*": [
            "--layout-seat-avatar-size",
            "--layout-human-seat-avatar-size",
            "--layout-cinematic-avatar-size"
          ],
          "human-seat-zone": [
            "--layout-human-seat-avatar-size"
          ],
          "human-seat": [
            "--layout-human-seat-avatar-size",
            "--layout-sidebar-content-scale"
          ],
          "panel": [
            "--layout-table-dominance-frac",
            "--layout-table-view-height",
            "--layout-table-view-min-height",
            "--layout-table-view-max-height"
          ],
          "table-view": [
            "--layout-table-view-height",
            "--layout-table-view-min-height",
            "--layout-table-view-max-height",
            "--layout-card-base-scale",
            "--layout-card-scale",
            "--layout-card-table-base-width",
            "--layout-card-table-base-height",
            "--layout-card-mini-base-width",
            "--layout-card-mini-base-height",
            "--layout-table-card-auto-scale",
            "--layout-fit-additive-avatar-zoom"
          ],
          "claim-cluster": [
            "--layout-claim-cluster-center-x",
            "--layout-claim-cluster-center-y",
            "--layout-claim-cluster-width",
            "--layout-claim-cluster-height",
            "--layout-claim-avatar-size",
            "--layout-claim-avatar-zoom",
            "--layout-claim-avatar-border-radius",
            "--layout-claim-avatar-border-color",
            "--layout-claim-avatar-background"
          ],
          "claim-avatar-*": [
            "--layout-claim-avatar-size",
            "--layout-claim-avatar-zoom",
            "--layout-claim-avatar-border-radius",
            "--layout-claim-avatar-border-color",
            "--layout-claim-avatar-background"
          ],
          "claim-hand-bar": [
            "--layout-card-mini-base-width",
            "--layout-card-mini-base-height",
            "--layout-card-scale"
          ],
          "claim-rank-box": [
            "--layout-challenge-font-scale",
            "--layout-fit-font-scale"
          ],
          "claim-count-left": [
            "--layout-challenge-font-scale",
            "--layout-fit-font-scale"
          ],
          "claim-times-left": [
            "--layout-challenge-font-scale",
            "--layout-fit-font-scale"
          ],
          "claim-count-right": [
            "--layout-challenge-font-scale",
            "--layout-fit-font-scale"
          ],
          "claim-times-right": [
            "--layout-challenge-font-scale",
            "--layout-fit-font-scale"
          ],
          "cinematic": [
            "--layout-cinematic-avatar-size"
          ],
          "action-column": [
            "--layout-action-column-height-scale",
            "--layout-action-column-max-height"
          ],
          "controls": [
            "--layout-controls-height-scale",
            "--layout-controls-max-height",
            "--layout-controls-padding-y",
            "--layout-controls-padding-x",
            "--layout-controls-gap"
          ],
          "challenge-prompt": [
            "--layout-challenge-font-scale",
            "--layout-challenge-image-scale",
            "--layout-challenge-gap-scale",
            "--layout-controls-height-scale",
            "--layout-controls-max-height",
            "--layout-controls-padding-y",
            "--layout-controls-padding-x",
            "--layout-controls-gap"
          ],
          "betting-status-anchor": [
            "--layout-betting-title-offset-y"
          ],
          "betting-status-title": [
            "--layout-challenge-font-scale",
            "--layout-fit-font-scale"
          ],
          "betting-status-line": [
            "--layout-challenge-font-scale",
            "--layout-fit-font-scale"
          ],
          "betting-left-contribution-anchor": [
            "--layout-betting-left-slot-offset-x",
            "--layout-betting-left-slot-offset-y",
            "--layout-betting-contribution-coin-size"
          ],
          "betting-right-contribution-anchor": [
            "--layout-betting-right-slot-offset-x",
            "--layout-betting-right-slot-offset-y",
            "--layout-betting-contribution-coin-size"
          ],
          "betting-choice-anchor": [
            "--layout-betting-choice-offset-y"
          ],
          "betting-tier-buttons": [
            "--layout-betting-coin-button-size",
            "--layout-betting-tier-gap"
          ],
          "hand": [
            "--hand-height-frac",
            "--layout-hand-height-scale",
            "--layout-hand-min-height",
            "--layout-hand-max-height",
            "--layout-hand-max-row-height",
            "--layout-hand-card-min-width",
            "--layout-hand-card-max-width",
            "--layout-hand-card-min-height",
            "--layout-hand-card-max-height",
            "--layout-hand-card-gap-min",
            "--layout-hand-card-gap-max",
            "--layout-hand-wrap-padding-y",
            "--layout-hand-wrap-padding-x",
            "--layout-hand-wrap-gap",
            "--layout-hand-panel-background",
            "--layout-hand-panel-border",
            "--layout-hand-panel-outline",
            "--layout-hand-panel-shadow",
            "--layout-card-base-scale",
            "--layout-card-hand-scale",
            "--layout-card-scale",
            "--layout-card-hit-min-width",
            "--layout-card-hit-min-height",
            "--layout-card-label-font-base",
            "--layout-card-label-gap-base",
            "--layout-card-label-padding-y-base",
            "--layout-card-label-padding-x-base",
            "--layout-card-label-offset-base",
            "--layout-card-label-radius-base"
          ],
          "log": [
            "--layout-event-log-max-height",
            "--layout-event-log-padding-y",
            "--layout-event-log-padding-x",
            "--layout-event-log-gap",
            "--layout-log-item-padding-y",
            "--layout-log-item-padding-x",
            "--layout-log-max-row-height"
          ]
        },
        "selectorVarsByProjId": {
          "table-view": {
            ".tableViewCard, .tableViewCard img": [
              "--layout-card-base-scale",
              "--layout-card-scale",
              "--layout-card-table-base-width",
              "--layout-card-table-base-height"
            ],
            ".claimHandBar, .claimHandBar .tableViewCard, .claimHandBar .tableViewCard img": [
              "--layout-card-mini-base-width",
              "--layout-card-mini-base-height",
              "--layout-card-scale"
            ],
            ".actorAvatarFloat, .reactorAvatarFloat, .actorAvatarFloat canvas, .reactorAvatarFloat canvas, .seatPortrait": [
              "--layout-seat-avatar-size",
              "--layout-human-seat-avatar-size",
              "--layout-cinematic-avatar-size",
              "--layout-sidebar-content-scale"
            ],
            ".claimRankBox, .claimCountBoxLeft, .claimCountBoxRight, .turnSpotlightNameBar": [
              "--layout-challenge-font-scale",
              "--layout-fit-font-scale"
            ]
          },
          "sidebar": {
            ".seatAvatarBox, .seatPortrait": [
              "--layout-seat-avatar-size",
              "--layout-sidebar-content-scale"
            ],
            ".seatName, .seatMeta, .seatChipBadge, .seatStatus, .seatTrickLoadoutInfo, .seatSeed, .seatTags": [
              "--layout-sidebar-content-scale"
            ]
          },
          "seat-*": {
            ".seatAvatarBox, .seatPortrait": [
              "--layout-seat-avatar-size",
              "--layout-sidebar-content-scale"
            ],
            ".seatName, .seatMeta, .seatChipBadge, .seatStatus, .seatTrickLoadoutInfo, .seatSeed, .seatTags": [
              "--layout-sidebar-content-scale"
            ]
          },
          "human-seat": {
            ".seatAvatarBox, .seatPortrait": [
              "--layout-human-seat-avatar-size"
            ],
            ".seatName, .seatMeta, .seatStatus, .seatTrickLoadoutInfo, .humanSeatChipBadge": [
              "--layout-sidebar-content-scale"
            ]
          },
          "hand": {
            ".card, .cardArt": [
              "--layout-card-base-scale",
              "--layout-card-hand-scale",
              "--layout-card-scale",
              "--layout-hand-card-min-width",
              "--layout-hand-card-max-width",
              "--layout-hand-card-min-height",
              "--layout-hand-card-max-height",
              "--layout-card-hit-min-width",
              "--layout-card-hit-min-height"
            ],
            ".cardLabel, .cardGlyph, .cardText": [
              "--layout-card-label-font-base",
              "--layout-card-label-gap-base",
              "--layout-card-label-padding-y-base",
              "--layout-card-label-padding-x-base",
              "--layout-card-label-offset-base",
              "--layout-card-label-radius-base",
              "--layout-card-scale"
            ],
            ".handScroll": [
              "--layout-hand-card-gap-min",
              "--layout-hand-card-gap-max"
            ]
          }
        },
        "fallbackVars": [
          "--layout-app-gap",
          "--layout-app-padding",
          "--layout-sidebar-width",
          "--layout-sidebar-content-scale",
          "--layout-table-view-height",
          "--layout-table-view-min-height",
          "--layout-table-view-max-height",
          "--layout-table-dominance-frac",
          "--layout-action-column-height-scale",
          "--layout-action-column-max-height",
          "--layout-controls-height-scale",
          "--layout-controls-max-height",
          "--layout-hand-height-scale",
          "--layout-card-base-scale",
          "--layout-card-hand-scale",
          "--layout-hand-min-height",
          "--layout-hand-max-height",
          "--layout-hand-card-min-width",
          "--layout-hand-card-max-width",
          "--layout-hand-card-min-height",
          "--layout-hand-card-max-height",
          "--layout-hand-wrap-padding-y",
          "--layout-hand-wrap-padding-x",
          "--layout-hand-wrap-gap",
          "--layout-event-log-max-height",
          "--layout-log-max-row-height"
        ]
      }
    },
    "cssRootVars": {
      "--bg": "#15110f",
      "--bg2": "#221917",
      "--panel": "rgba(46, 34, 30, 0.95)",
      "--panel-soft": "rgba(67, 49, 43, 0.9)",
      "--accent": "#c89952",
      "--accent-2": "#f2d08f",
      "--danger": "#c85a5a",
      "--ok": "#66b17c",
      "--text": "rgba(255,255,255,0.9)",
      "--muted": "#cdbb9f",
      "--card": "#f8f1df",
      "--card-text": "#32231d",
      "--wild": "#f1d347",
      "--shadow": "0 10px 24px rgba(0,0,0,0.28)",
      "--radius": "18px",
      "--layout-viewport-width": "1920px",
      "--layout-viewport-height": "1080px",
      "--layout-hand-min-height": "160px",
      "--layout-hand-max-height": "360px",
      "--layout-sidebar-width": "280px",
      "--layout-app-gap": "8px",
      "--layout-app-padding": "8px",
      "--layout-seat-avatar-size": "132px",
      "--layout-human-seat-avatar-size": "204px",
      "--layout-cinematic-avatar-size": "132px",
      "--layout-tankan-edge-inset": "10px",
      "--layout-cinematic-tankan-font-size": "clamp(1.4rem, 3vw, 3.2rem)",
      "--layout-cinematic-tankan-letter-spacing": "0.08em",
      "--layout-cinematic-tankan-color": "var(--accent-2)",
      "--layout-cinematic-tankan-text-shadow": "0 2px 8px rgba(0,0,0,0.72)",
      "--layout-cinematic-tankan-initial-opacity": "0",
      "--layout-cinematic-tankan-opacity": "0.92",
      "--layout-cinematic-tankan-animation": "cinTankanRise 260ms ease-out both",
      "--layout-cinematic-tankan-rise-offset": "12px",
      "--layout-cinematic-tankan-z-index": "10012",
      "--layout-hand-card-min-width": "86px",
      "--layout-hand-card-max-width": "86px",
      "--layout-hand-card-min-height": "164px",
      "--layout-hand-card-max-height": "164px",
      "--layout-hand-card-gap-min": "6px",
      "--layout-hand-card-gap-max": "6px",
      "--layout-event-log-max-height": "78px",
      "--layout-controls-padding-y": "12px",
      "--layout-controls-padding-x": "12px",
      "--layout-controls-gap": "10px",
      "--layout-hand-wrap-padding-y": "8px",
      "--layout-hand-wrap-padding-x": "12px",
      "--layout-hand-wrap-gap": "6px",
      "--layout-hand-card-shell-width-offset": "4px",
      "--layout-hand-card-label-inset-left": "2px",
      "--layout-hand-card-label-inset-bottom": "2px",
      "--layout-hand-panel-background": "transparent",
      "--layout-hand-panel-border": "0",
      "--layout-hand-panel-outline": "none",
      "--layout-hand-panel-shadow": "none",
      "--layout-event-log-padding-y": "8px",
      "--layout-event-log-padding-x": "12px",
      "--layout-event-log-gap": "6px",
      "--layout-log-item-padding-y": "9px",
      "--layout-log-item-padding-x": "10px",
      "--layout-seat-info-padding-y": "8px",
      "--layout-seat-info-padding-x": "10px",
      "--layout-challenge-pane-padding-y": "8px",
      "--layout-challenge-pane-padding-x": "10px",
      "--layout-table-view-min-height": "260px",
      "--layout-table-view-max-height": "680px",
      "--layout-table-dominance-frac": "0.56",
      "--layout-turn-spotlight-avatar-size": "180px",
      "--layout-claim-cluster-center-x": "0.5",
      "--layout-claim-cluster-center-y": "0.54",
      "--layout-claim-cluster-width": "78",
      "--layout-claim-cluster-height": "48",
      "--layout-table-card-container-scale": "1.25",
      "--layout-table-card-content-scale": "0.8",
      "--layout-claim-avatar-size": "270px",
      "--layout-claim-avatar-zoom": "1.2",
      "--layout-claim-avatar-border-radius": "12px",
      "--layout-claim-avatar-border-color": "rgba(242,208,143,0.28)",
      "--layout-claim-avatar-background": "rgba(22,16,14,0.72)",
      "--layout-claim-title-offset-y": "-150px",
      "--layout-claim-bet-controls-offset-y": "150px",
      "--layout-claim-title-scale": "1.5",
      "--layout-betting-title-offset-y": "-80%",
      "--layout-betting-choice-offset-y": "115%",
      "--layout-betting-left-slot-offset-x": "260px",
      "--layout-betting-left-slot-offset-y": "150px",
      "--layout-betting-right-slot-offset-x": "-260px",
      "--layout-betting-right-slot-offset-y": "150px",
      "--layout-betting-coin-button-size": "clamp(58px, 8.6vw, 86px)",
      "--layout-betting-contribution-coin-size": "clamp(48px, 6.7vw, 72px)",
      "--layout-betting-tier-gap": "clamp(10px, 2.2vw, 20px)",
      "--layout-turn-spotlight-offset-x": "10px",
      "--layout-turn-spotlight-offset-y": "10px",
      "--layout-cinematic-player-info-offset": "12px",
      "--layout-cinematic-player-info-font": "2.1rem",
      "--layout-cinematic-burst-font": "2rem",
      "--layout-cinematic-burst-duration": "2.1s",
      "--layout-liar-burst-font": "3.2rem",
      "--layout-liar-burst-duration": "3.2s",
      "--layout-liar-burst-end-y": "-180%",
      "--layout-flame-x": "50%",
      "--layout-flame-y": "14%",
      "--layout-flame-core-alpha": "0.4",
      "--layout-flame-mid-alpha": "0.27",
      "--layout-flame-far-alpha": "0.14",
      "--layout-flame-flicker-seconds": "2.9s",
      "--layout-flame-enabled": "1",
      "--layout-card-shadow-offset-x": "1.5px",
      "--layout-card-shadow-offset-y": "9px",
      "--layout-card-shadow-blur": "12px",
      "--layout-card-shadow-spread": "-2px",
      "--layout-card-shadow-alpha": "0.34",
      "--layout-card-contact-alpha": "0.2",
      "--layout-trick-info-glyph-size": "14px",
      "--layout-trick-info-gap": "6px",
      "--layout-trick-info-item-gap": "4px",
      "--layout-trick-info-margin-top": "6px",
      "--layout-trick-info-letter-spacing": "0.05em",
      "--layout-trick-info-max-width": "220px",
      "--layout-trick-info-seat-amount-column-min-em": "1.2em",
      "--layout-trick-info-deck-amount-column-min-em": "1.5em",
      "--layout-trick-symbol-filter": "drop-shadow(0 1px 2px rgba(0,0,0,0.55))",
      "--layout-punish-button-card-width": "34px",
      "--layout-punish-button-card-height": "48px",
      "--layout-cinematic-punish-button-card-width": "96px",
      "--layout-cinematic-punish-button-card-height": "136px"
    },
    "uiText": {
      "initialBanner": "Open a round by selecting one or more cards, then declare a number.",
      "yourLeadBanner": "Your lead. Select cards and declare any number.",
      "pickCardWarning": "Pick at least one card before playing.",
      "challengeTimerLabel": "Auto: let it stand",
      "challengePromptTemplate": "{seat} declared {count} × {rank}. Challenge before the timer runs out, or let it stand.",
      "challengeBurstText": "LIAR!!!",
      "letStandButton": "Let it stand",
      "tableLocation": "Injimi's Underclub"
    },

    "uiWobblyOutlines": {
      "enabled": true,
      "autoColoredBackgrounds": true,
      "minBackgroundAlpha": 0.02,
      "coloredBackgroundSelectors": [
        ".topbar",
        ".chip",
        ".turnSpotlight",
        ".turnSpotlightAvatar",
        ".turnSpotlightNameBar",
        ".aiSeat",
        ".humanSeatCard",
        ".humanSeatCard .seatAvatarBox",
        ".controls",
        ".controls select",
        ".controls button",
        ".chatLogBody",
        ".handWrap",
        ".handArrow",
        ".cardLabel",
        ".cardGlyph",
        ".eventLog",
        ".chatComposerInput",
        ".chatSendBtn",
        ".stakeTierBtn",
        ".challengePromptPane",
        ".timerTrack",
        ".timerFill",
        "details.debug",
        ".cin-result",
        ".emojiReactionPanel",
        ".emojiReactionBtn"
      ],
      "backgroundOptionalSelectors": [
        ".chatLogBody"
      ],
      "activeButtonSelectors": [
        "button:not(:disabled):not([aria-disabled=\"true\"])"
      ],
      "excludedColoredBackgroundSelectors": [
        "canvas",
        "img",
        "svg",
        "[data-wobbly-outline]",
        ".emojiReactionGlyph",
        ".emojiFxGlyph",
        ".shockGlyph"
      ],
      "defaultStyle": { "color": "#000000", "lineWidth": 7.2, "step": 23, "wobble": 1.25, "seed": 101, "outset": 4 },
      "styleRules": [
        { "selector": "[data-ui-wobbly-outline=\"challenge-prompt\"], [data-ui-wobbly-outline=\"control-panel\"], [data-ui-wobbly-outline=\"betting-controls\"]", "style": { "lineWidth": 7.4, "step": 25, "wobble": 1.35, "seed": 29, "outset": 4 } },
        { "selector": ".humanSeatCard", "style": { "lineWidth": 8, "step": 25, "wobble": 1.35, "seed": 59, "outset": 4 } },
        { "selector": ".eventLog", "style": { "lineWidth": 7.2, "step": 23, "wobble": 1.25, "seed": 71, "outset": 4 } },
        { "selector": ".chatLogBody", "style": { "lineWidth": 4.2, "step": 16, "wobble": 1, "seed": 79, "outset": 2 } },
        { "selector": ".aiSeat, .topbar, .controls, .challengePromptPane", "style": { "lineWidth": 7.4, "step": 25, "wobble": 1.35, "seed": 83, "outset": 4 } },
        { "selector": "button, select, .chip, .stakeTierBtn, .cardLabel, .cardGlyph, .handArrow, .chatComposerInput", "style": { "lineWidth": 3.2, "step": 12, "wobble": 0.95, "seed": 107, "outset": 2 } }
      ]
    },
    "assets": {
      "cards": {
        "preload": {
          "enabled": true
        },
        "hudBasePath": "./docs/assets/hud/",
        "wild": {
          "src": "2DScratchBoneWild.png",
          "fallbackSrc": "2DScratchBoneWild.png"
        },
        "flipped": {
          "src": "2DScratchboneFlipped.png",
          "fallbackSrc": "2DScratchBoneFlipped.png"
        },
        "rankTemplate": {
          "src": "2DScratchbone{rank}.png",
          "fallbackSrc": "2DScratchbones{rank}.png"
        }
      },
      "symbols": {
        "claimRankGlyphTemplateSrc": "./docs/assets/symbols/boneglyph{rank}.png",
        "claimMultiplyGlyphSrc": "./docs/assets/symbols/multglyph.png",
        "trickGlyphSrc": {
          "smuggle": "./docs/assets/symbols/boneglyph_smuggle.png",
          "trap": "./docs/assets/symbols/boneglyph_trap.png",
          "punish": "./docs/assets/symbols/boneglyph_punish.png"
        }
      },
      "hud": {
        "cinematicTokenIconSrc": "./docs/assets/hud/coin_tinmoon.png",
        "coinFallbackTierId": "tinmoon",
        "claimClusterFontFamily": "\"KhymeryyanRomanLetters+Numbers\", serif",
        "claimClusterFontSrc": "./docs/assets/hud/KhymeryyanRomanLetters+Numbers.otf.ttf",
        "claimMultiplyGlyphScale": 0.5,
        "claimMultiplyGlyphInvert": true,
        "stakeTierCoinSrc": {
          "sun": "./docs/assets/hud/coin_sun.png",
          "tinmoon": "./docs/assets/hud/coin_tinmoon.png",
          "eclipse": "./docs/assets/hud/coin_eclipse.png"
        }
      },
      "audio": {
        "enabled": true,
        "sfxVolume": 0.92,
        "footsteps": {
          "enabled": true,
          "volume": 0.85,
          "surfaces": {
            "grass": {
              "urls": [
                "assets/audio/sfx/footsteps/sfx_grassstep_1.mp3",
                "assets/audio/sfx/footsteps/sfx_grassstep_2.mp3",
                "assets/audio/sfx/footsteps/sfx_grassstep_3.mp3"
              ]
            },
            "gravel": {
              "urls": [
                "assets/audio/sfx/footsteps/sfx_gravelstep_1.mp3",
                "assets/audio/sfx/footsteps/sfx_gravelstep_2.mp3",
                "assets/audio/sfx/footsteps/sfx_gravelstep_3.mp3",
                "assets/audio/sfx/footsteps/sfx_gravelstep_4.mp3",
                "assets/audio/sfx/footsteps/sfx_gravelstep_5.mp3"
              ]
            },
            "water": {
              "urls": [
                "assets/audio/sfx/footsteps/sfx_waterstep_1.mp3",
                "assets/audio/sfx/footsteps/sfx_waterstep_2.mp3",
                "assets/audio/sfx/footsteps/sfx_waterstep_3.mp3",
                "assets/audio/sfx/footsteps/sfx_waterstep_4.mp3",
                "assets/audio/sfx/footsteps/sfx_waterstep_5.mp3"
              ]
            }
          }
        },
        "bgmVolume": 0.48,
        // Played instead of the area's normal bgm/ambient cues whenever
        // isPlayerInCombat() is true (see updateAmbientCues in music-system.js).
        // Combat tracks loop by default until the existing combat state clears.
        // Area BGM/cues tagged exclusiveSoundtrack stay in control instead, which
        // keeps authored special soundtracks such as Just Beyond the Torchlight
        // uninterrupted and leaves room for more opt-outs later. Inside generated ruins
        // (Harlyao ruins and the Hachutu Root Temple) combat plays Just Beyond the Torchlight instead of Pure Focus.
        "combatBgm": [
          { "url": "assets/audio/music/bgm/bgm_pure_focus.m4a", "loop": true, "gaplessLoop": { "sourceSampleRate": 44100, "encoderDelaySamples": 2048, "paddingSamples": 631, "contentSamples": 5667209 }, "excludeConditions": { "maps": ["map_i_dev_random_ruin"] } },
          { "url": "assets/audio/music/bgm/bgm_just_beyond_the_torchlight.ogg", "loop": true, "conditions": { "maps": ["map_i_dev_random_ruin"] } }
        ],
        // Short musical stings fired by explicit gameplay milestones through
        // Music.playGameplayCue(); they use the BGM volume path without taking
        // ownership away from the currently scheduled area/combat soundtrack.
        "gameplayCues": {
          "fishCaught": { "url": "assets/audio/music/cues/gameplaycues/gpq_fish_caught.m4a", "volume": 1, "duckBackground": true, "duckOutMs": 90, "duckInMs": 260 },
          "progressDeeper": { "url": "assets/audio/music/cues/gameplaycues/gpq_progress_deeper.m4a", "volume": 1 }
        },
        "startupBgm": { "url": "assets/audio/music/bgm/bgm_remembrance.m4a", "loop": true },
        "musicFadeMs": 280,
        "songFadeInMs": 2200,
        "songFadeOutMs": 2600,
        "bgsFadeMs": 1600,
        "ambientCueMinDelaySec": 20,
        "ambientCueMaxDelaySec": 45,
        // Gap after each finished cue is one of these, picked when the cue ends;
        // shorter gaps are likelier. Overrides the min/max range above.
        "ambientCueDelayChoicesSec": [
          { "sec": 0, "weight": 5 },
          { "sec": 4, "weight": 4 },
          { "sec": 8, "weight": 3 },
          { "sec": 12, "weight": 2 },
          { "sec": 16, "weight": 1 }
        ],
        "ambientCuePhaseDurationSec": 120, // Stage B runs random standalone cues for two minutes after each complete song.
        "areaBgm": {
          "map_i_dev_random_ruin": [
            { "url": "assets/audio/music/bgm/bgm_of_bygone_Kings.ogg", "loop": true }
          ],
          "farm": [
            { "url": "assets/audio/music/bgm/bgm_farm1.m4a", "fallback": true, "rainingOnly": true },
            { "url": "assets/audio/music/bgm/bgm_still_waking_up.mp3", "sunriseOnly": true, "oncePerDay": true, "sunriseHour": 6, "sunriseWindowHours": 1 },
            { "url": "assets/audio/music/bgm/bgm_quiet_hope.m4a", "startHour": 6, "endHour": 12 },
            { "url": "assets/audio/music/bgm/bgm_gentle_twilight.m4a", "startHour": 2, "endHour": 19 },
            { "url": "assets/audio/music/bgm/bgm_follow_the_signs.ogg", "nightOnly": true }
          ],
          "town": [
            { "url": "assets/audio/music/bgm/bgm_farm1.m4a", "fallback": true, "rainingOnly": true },
            { "url": "assets/audio/music/bgm/bgm_still_waking_up.mp3", "sunriseOnly": true, "oncePerDay": true, "sunriseHour": 6, "sunriseWindowHours": 1 },
            { "url": "assets/audio/music/bgm/bgm_quiet_hope.m4a", "startHour": 6, "endHour": 12 },
            { "url": "assets/audio/music/bgm/bgm_gentle_twilight.m4a", "startHour": 2, "endHour": 19 },
            { "url": "assets/audio/music/bgm/bgm_follow_the_signs.ogg", "nightOnly": true }
          ],
          "map_northern_cliffs": [
            { "url": "assets/audio/music/bgm/bgm_what_the_winds_carry.mp3", "fallback": true },
            { "url": "assets/audio/music/bgm/bgm_still_waking_up.mp3", "sunriseOnly": true, "oncePerDay": true, "sunriseHour": 6, "sunriseWindowHours": 1 }
          ],
          "map_southern_cloud_forest": [
            { "url": "assets/audio/music/bgm/bgm_The_Undergrowth.ogg", "nightOnly": true, "exclusiveSoundtrack": true },
            { "url": "assets/audio/music/bgm/bgm_still_waking_up.mp3", "sunriseOnly": true, "oncePerDay": true, "sunriseHour": 6, "sunriseWindowHours": 1 }
          ],
          "map_western_slope": [
            { "url": "assets/audio/music/bgm/bgm_snow_and_darkness.m4a", "nightOnly": true, "exclusiveSoundtrack": true },
            { "url": "assets/audio/music/bgm/bgm_still_waking_up.mp3", "sunriseOnly": true, "oncePerDay": true, "sunriseHour": 6, "sunriseWindowHours": 1 }
          ],
          "map_eastern_mire": [
            { "url": "assets/audio/music/bgm/bgm_still_waking_up.mp3", "sunriseOnly": true, "oncePerDay": true, "sunriseHour": 6, "sunriseWindowHours": 1 }
          ]
        },
        "bgs": {
          "birds": "assets/audio/sfx/bgs/bgs_birds1.mp3",
          "birdsVolume": 0.24,
          "nightbugs": "assets/audio/sfx/bgs/bgs_nightbugs1.mp3",
          "nightbugsVolume": 0.34,
          "wind1": "assets/audio/sfx/bgs/bgs_wind1.mp3",
          "wind1Volume": 0.24,
          "wind2": "assets/audio/sfx/bgs/bgs_wind2.mp3",
          "wind2Volume": 0.18,
          "windblownBody": "assets/audio/sfx/bgs/sfx_windblown_body_bright.ogg",
          "gentlerain": "assets/audio/sfx/bgs/bgs_gentlerain1.mp3",
          "gentlerainVolume": 0.45,
          "midrain": "assets/audio/sfx/bgs/bgs_midrain1.mp3",
          "midrainVolume": 0.55,
          "heavyrain": "assets/audio/sfx/bgs/bgs_heavyrain1.mp3",
          "heavyrainVolume": 0.65
        },
        "furnitureSfx": {
          "fireplace": { "url": "assets/audio/sfx/bgs/bgs_fire1.wav", "rangeTiles": 6, "volume": 0.65 }
        },
        // Flask gameplay emits semantic phases without importing the audio
        // system. Map a phase to an objectSfx key when a recording is available;
        // null keeps that phase intentionally silent and diagnosable.
        "alchemyFlasks": {
          "aimStart": null,
          "release": null,
          "impact": "flaskImpact"
        },
        // Generic object/machine/UI interaction sfx — see playObjectSfx in
        // game.js and docs/assets/audio/sfx/README.md. Entries may use a real
        // recording (`url`) and optionally provide a fallback placeholder
        // for missing media. Set `preload: true` for frequently used cues.
        "objectSfx": {
          "enabled": true,
          "flaskImpact": {
            "url": "assets/audio/sfx/sfx_flask_shatter.mp3",
            "volume": 0.9,
            "preload": true
          },
          "shattercaskBlast": {
            "url": "assets/audio/sfx/sfx_shattercask.m4a",
            "volume": 0.95,
            "preload": true
          },
          "witchBombBlast": { // Used by HronalWitchBombs for the dedicated lowblast detonation sound.
            "url": "assets/audio/sfx/sfx_lowblast.mp3",
            "volume": 0.95,
            "reverseTailSeconds": 0.6,
            "preload": true
          },
          "igniteLarge": { "url": "assets/audio/sfx/sfx_ignite_big.m4a", "volume": 0.85, "preload": true },
          "igniteSmall": { "url": "assets/audio/sfx/sfx_ignite_small.m4a", "volume": 0.78, "preload": true },
          "wagonWheels": { "url": "assets/audio/sfx/sfx_wagon_wheels.mp3", "volume": 0.8, "preload": true },
          "wagonLanding": { "url": "assets/audio/sfx/sfx_wagon_landing.mp3", "volume": 0.9, "preload": true },
          "stoneActivator": { "url": "assets/audio/sfx/sfx_stone_activator.m4a", "volume": 0.8, "preload": true },
          "stoneMechanism": { "url": "assets/audio/sfx/sfx_stone_mechanism.m4a", "volume": 0.86, "preload": true },
          "stoneBeat1": { "url": "assets/audio/sfx/sfx_stonebeat-1.mp3", "volume": 0.8, "preload": true },
          "stoneBeat2": { "url": "assets/audio/sfx/sfx_stonebeat-2.mp3", "volume": 0.8, "preload": true },
          "stoneBeat3": { "url": "assets/audio/sfx/sfx_stonebeat-3.mp3", "volume": 0.8, "preload": true },
          "stoneBeat4": { "url": "assets/audio/sfx/sfx_stonebeat-4.mp3", "volume": 0.8, "preload": true },
          "uiClick": {
            "url": "assets/audio/sfx/ui/sfx_ui_click.mp3",
            "placeholderUrl": "assets/audio/sfx/placeholders/placeholder_ui_click.wav",
            "volume": 0.35
          },
          "error": {
            "url": "assets/audio/sfx/ui/sfx_ui_error.mp3",
            "placeholderUrl": "assets/audio/sfx/placeholders/placeholder_ui_error.wav",
            "volume": 0.5
          },
          "dig": {
            "url": "assets/audio/sfx/sfx_dig.mp3?v=20260828loud2",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_gravelstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_3.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_4.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_5.mp3"
            ],
            "volume": 1,
            "preload": true
          },
          "pick": {
            "url": "assets/audio/sfx/sfx_pick.mp3",
            "volume": 0.8,
            "preload": true
          },
          "chop": {
            "url": "assets/audio/sfx/sfx_chop.mp3",
            "volume": 0.8,
            "preload": true
          },
          "breakTree": {
            "url": "assets/audio/sfx/sfx_break_tree.mp3",
            "volume": 0.8,
            "preload": true
          },
          "puzzleComplete": {
            "url": "assets/audio/sfx/sfx_break_rock.mp3",
            "volume": 0.8,
            "pitch": 0.58,
            "gainBoost": 1.45,
            "generatedStoneKchunk": true,
            "preload": true
          },
          "breakRock": {
            "url": "assets/audio/sfx/sfx_break_rock.mp3",
            "volume": 0.8,
            "preload": true
          },
          "ruinCoffinShriek": { "url": "assets/audio/sfx/utterances/sfx_skeletonshriek_1.ogg", "volume": 0.86, "preload": true }, // Spatial one-shot as the wall coffin starts opening.
          "witchBombGroundHit": { "url": "assets/audio/sfx/combat/sfx_blunt_hit_large.mp3", "volume": 0.96, "preload": true }, // Runtime supplies the exact -9-semitone pitch shift.
          "beastTrapMechanism": { "url": "assets/audio/sfx/combat/sfx_loading_mechanism.m4a", "volume": 0.42, "preload": true }, // Crossbow's rangedLoad recording via the positional, duration-preserving object mixer.
          "climbStep": {
            "url": "assets/audio/sfx/farming/sfx_climb_step.mp3",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_gravelstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_3.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_4.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_5.mp3"
            ],
            "volume": 0.8,
            "pitch": 0.5,
            "gainBoost": 3
          },
          "harvest": {
            "url": "assets/audio/sfx/farming/sfx_harvest.mp3",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_grassstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_grassstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_grassstep_3.mp3"
            ],
            "volume": 0.9,
            "pitch": 0.95,
            "gainBoost": 3
          },
          "fishCast": {
            "url": "assets/audio/sfx/farming/sfx_fish_cast.mp3",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_waterstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_3.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_4.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_5.mp3"
            ],
            "volume": 0.9,
            "pitch": 0.9,
            "gainBoost": 3
          },
          "fishBite": {
            "url": "assets/audio/sfx/farming/sfx_fish_bite.mp3",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_waterstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_3.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_4.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_5.mp3"
            ],
            "volume": 1,
            "pitch": 0.85,
            "gainBoost": 3
          },
          "fishMiss": {
            "url": "assets/audio/sfx/farming/sfx_fish_miss.mp3",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_waterstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_3.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_4.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_5.mp3"
            ],
            "volume": 0.8,
            "pitch": 0.55,
            "gainBoost": 3
          },
          "processStart": {
            "url": "assets/audio/sfx/processing/sfx_process_start.mp3",
            "placeholderUrl": "assets/audio/sfx/placeholders/placeholder_process_start.wav",
            "volume": 0.7
          },
          "processPestle": {
            "url": "assets/audio/sfx/processing/sfx_process_pestle.mp3",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_gravelstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_3.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_4.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_5.mp3"
            ],
            "volume": 0.85,
            "pitch": 0.75
          },
          "processSqueezer": {
            "url": "assets/audio/sfx/processing/sfx_process_squeezer.mp3",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_waterstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_3.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_4.mp3",
              "assets/audio/sfx/footsteps/sfx_waterstep_5.mp3"
            ],
            "volume": 0.8,
            "pitch": 0.85
          },
          "processHandmill": {
            "url": "assets/audio/sfx/processing/sfx_process_handmill.mp3",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_gravelstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_3.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_4.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_5.mp3"
            ],
            "volume": 0.8,
            "pitch": 1.15
          },
          "processDryingrack": {
            "url": "assets/audio/sfx/processing/sfx_process_dryingrack.mp3",
            "placeholderUrl": "assets/audio/sfx/placeholders/placeholder_process_dryingrack.wav",
            "volume": 0.7
          },
          "processSmoker": {
            "url": "assets/audio/sfx/processing/sfx_process_smoker.mp3",
            "placeholderUrl": "assets/audio/sfx/placeholders/placeholder_process_smoker.wav",
            "volume": 0.7
          },
          "processAgingbarrel": {
            "url": "assets/audio/sfx/processing/sfx_process_agingbarrel.mp3",
            "placeholderUrls": [
              "assets/audio/sfx/footsteps/sfx_gravelstep_1.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_2.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_3.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_4.mp3",
              "assets/audio/sfx/footsteps/sfx_gravelstep_5.mp3"
            ],
            "volume": 0.85,
            "pitch": 0.6
          },
          "processAgingvase": {
            "url": "assets/audio/sfx/processing/sfx_process_agingvase.mp3",
            "placeholderUrl": "assets/audio/sfx/placeholders/placeholder_process_agingvase.wav",
            "volume": 0.7
          }
        },
        "combatSfx": {
          "enabled": true,
          "weaponSwing1": { "url": "assets/audio/sfx/combat/sfx_swing_1.mp3", "volume": 1.0, "pitchVarianceMul": 0.025, "preload": true },
          "weaponSwing2": { "url": "assets/audio/sfx/combat/sfx_swing_2.mp3", "volume": 1.0, "pitchVarianceMul": 0.025, "preload": true },
          "weaponSwing3": { "url": "assets/audio/sfx/combat/sfx_swing_3.mp3", "volume": 1.0, "pitchVarianceMul": 0.025, "preload": true },
          "quickAttackBonusSlash": { "url": "assets/audio/sfx/combat/sfx_anime_slash.wav", "volume": 0.9, "preload": true }, // Plays for every player/NPC Quick Attack hit whose conditional bonus actually procs.
          "soursapSplat": { "url": "assets/audio/sfx/combat/sfx_splat_1.mp3", "volume": 0.9, "preload": true }, // Reuses the Drenkirra pellet wet splat at the fruit's explosion position.
          "harpoonHit": { "url": "assets/audio/sfx/sfx_harpoon_hit_1.mp3", "volume": 1.0 },
          "rangedLoad": { "url": "assets/audio/sfx/combat/sfx_loading_mechanism.m4a", "volume": 0.42, "pitchVarianceMul": 0.025 },
          "blowgunLoad": { "url": "assets/audio/sfx/sfx_load_dart.m4a", "volume": 0.42, "pitchVarianceMul": 0.025 }, // Dedicated blowgun loading recording (currently committed as sfx_load_dart.m4a).
          "rangedFire": { "url": "assets/audio/sfx/combat/sfx_shootarrow.m4a", "volume": 1.0, "pitchVarianceMul": 0.02 },
          "rangedImpact": { "url": "assets/audio/sfx/combat/sfx_arrow_hit.mp3", "volume": 1.0, "pitchVarianceMul": 0.025, "preload": true },
          "creatureClawHit": { "url": "assets/audio/sfx/combat/sfx_claw-basic.m4a", "volume": 0.9, "pitchVarianceMul": 0.06 },
          "weaponHitSharpSmall": { "url": "assets/audio/sfx/combat/sfx_sharp_hit_small.mp3", "volume": 0.9, "pitchVarianceMul": 0.025, "preload": true },
          "weaponHitSharpMedium": { "url": "assets/audio/sfx/combat/sfx_sharp_hit_medium.mp3", "volume": 0.92, "pitchVarianceMul": 0.025, "preload": true },
          "weaponHitSharpLarge": { "url": "assets/audio/sfx/combat/sfx_sharp_hit_large.ogg", "volume": 0.96, "pitchVarianceMul": 0.02, "preload": true },
          "weaponHitSharpHuge": { "url": "assets/audio/sfx/combat/sfx_sharp_hit_huge.mp3", "volume": 1.0, "pitchVarianceMul": 0.015, "preload": true },
          "weaponHitBluntSmall": { "url": "assets/audio/sfx/combat/sfx_blunt_hit_small.mp3", "volume": 0.9, "pitchVarianceMul": 0.025, "preload": true },
          "weaponHitBluntMedium": { "url": "assets/audio/sfx/combat/sfx_blunt_hit_medium.mp3", "volume": 0.92, "pitchVarianceMul": 0.025, "preload": true },
          "weaponHitBluntLarge": { "url": "assets/audio/sfx/combat/sfx_blunt_hit_large.mp3", "volume": 0.96, "pitchVarianceMul": 0.02, "preload": true },
          "weaponHitBluntHuge": { "url": "assets/audio/sfx/combat/sfx_blunt_hit_huge.mp3", "volume": 1.0, "pitchVarianceMul": 0.015, "preload": true },
          "counterShieldBlock": { "url": "assets/audio/sfx/combat/sfx_block.mp3", "volume": 1.0, "pitchVarianceMul": 0.02, "preload": true },
          "bandageStart": { "url": "assets/audio/sfx/combat/sfx_bandage_start.mp3", "volume": 1.0, "gainBoost": 2 },
          "bandageLoop": { "url": "assets/audio/sfx/combat/sfx_bandage_loop.mp3", "volume": 1.0, "preload": true, "overlapMs": 120 },
          "creatureBark": {
            "url": "assets/audio/sfx/sfx_gar-wolf_bark.wav",
            "volume": 0.85,
            "pitchVarianceMul": 0.04,
            "species": {
              "gar-wolf": { "pitch": 1.0 },
              "gar-wolf-alpha": { "pitch": 0.78 },
              "dabinggi-hound": { "pitch": 1.32 },
              "grehlr": { "url": "assets/audio/sfx/sfx_grehlr_rawr.wav", "pitch": 1.0 },
              "drenkirra": { "pitch": 1.15 }
            }
          }
        },
        "movement": {
          "handToTable": { "url": "./docs/assets/audio/sfx/tablesounds/boneclack1.m4a", "pitch": 1.0, "tempo": 1.0, "volume": 0.95 },
          "tableToClaim": { "url": "./docs/assets/audio/sfx/tablesounds/boneclack1.m4a", "pitch": 1.08, "tempo": 1.0, "volume": 0.9 },
          "claimToHand": { "url": "./docs/assets/audio/sfx/tablesounds/boneclack1.m4a", "pitch": 0.92, "tempo": 0.98, "volume": 0.94 },
          "opponentToTable": { "url": "./docs/assets/audio/sfx/tablesounds/boneclack1.m4a", "pitch": 0.88, "tempo": 0.94, "volume": 0.9 },
          "fadeIn": { "url": "./docs/assets/audio/sfx/tablesounds/boneclack1.m4a", "pitch": 1.0, "tempo": 1.02, "volume": 0.78 },
          "lerpComplete": {
            "url": "./docs/assets/audio/sfx/tablesounds/boneclack1.m4a",
            "pitch": 1.0,
            "tempo": 1.0,
            "volume": 0.9,
            "leadMs": 120,
            "extraCardDelayMs": 12
          }
        },
        "challenge": {
          "start": { "url": "./docs/assets/audio/sfx/tablesounds/boneclack1.m4a", "pitch": 1.0, "tempo": 1.0, "volume": 1.0 },
          "liarBurst": { "url": "./docs/assets/audio/sfx/challenge/liarburst.mp3", "pitch": 1.0, "tempo": 1.0, "volume": 1.0 },
          "end": { "url": "./docs/assets/audio/sfx/tablesounds/boneclack1.m4a", "pitch": 1.0, "tempo": 1.0, "volume": 1.0 }
        },
        "payoutBurst": {
          "enabled": true,
          "jingles": [
            "./docs/assets/audio/sfx/tablesounds/coinjingle1.mp3",
            "./docs/assets/audio/sfx/tablesounds/coinjingle2.mp3",
            "./docs/assets/audio/sfx/tablesounds/coinjingle3.mp3"
          ],
          "spacingMinMs": 30,
          "spacingMaxMs": 70,
          "pitchCountMode": "preIncrement"
        },
        "dialogueLetter": {
          "enabled": true,
          "volume": 0.18,
          "durationMs": 24,
          "frequencyHz": 520,
          "frequencyVarianceHz": 35,
          "waveform": "square",
          "species": {
            "mao-ao": { "frequencyHz": 500 },
            "kenkari": { "frequencyHz": 430 },
            "rakakoan": { "frequencyHz": 610 },
            "tletingan": { "frequencyHz": 700 },
            "engh-sho": { "frequencyHz": 560 },
            "mashtzarr": { "frequencyHz": 360 }
          },
          "npcs": {}
        },
        "bgm": {
          "playlist": [
            "./docs/assets/audio/bgm/tankan_nocturne.mp3"
          ],
          "challenge": "./docs/assets/audio/bgm/challengeloop_placeholder.m4a"
        },
        "voice": {
          "wordByWord": true,
          "utterances": {
            "mao-ao": {
              "basePath": "./docs/assets/audio/sfx/voice/utterances/mao-ao/",
              "prefix": "mv01_",
              "volume": 0.9,
              "laugh": "laugh.ogg",
              "cuss": "cuss.ogg",
              "ntalk": ["ntalk1.ogg", "ntalk2.ogg", "ntalk3.ogg", "ntalk4.ogg"],
              "htalk": ["htalk1.ogg", "htalk2.ogg", "htalk3.ogg", "htalk4.ogg"],
              "atalk": ["atalk1.ogg", "atalk2.ogg", "atalk3.ogg", "atalk4.ogg"]
            },
            "kenkari": {
              "basePath": "./docs/assets/audio/sfx/voice/utterances/kenkari/",
              "prefix": "kv01_",
              "volume": 0.9,
              "laugh": "laugh.ogg",
              "cuss": "cuss.ogg",
              "ntalk": ["ntalk1.ogg", "ntalk2.ogg", "ntalk3.ogg", "ntalk4.ogg"],
              "htalk": ["htalk1.ogg", "htalk2.ogg", "htalk3.ogg", "htalk4.ogg"],
              "atalk": ["atalk1.ogg", "atalk2.ogg", "atalk3.ogg", "atalk4.ogg"]
            },
            "rakakoan": {
              "basePath": "./docs/assets/audio/sfx/voice/utterances/rakakoan/",
              "prefix": "rv01_",
              "volume": 0.9,
              "laugh": "laugh.ogg",
              "cuss": "cuss.ogg",
              "ntalk": ["ntalk1.ogg", "ntalk2.ogg", "ntalk3.ogg", "ntalk4.ogg"],
              "htalk": ["htalk1.ogg", "htalk2.ogg", "htalk3.ogg", "htalk4.ogg"],
              "atalk": ["atalk1.ogg", "atalk2.ogg", "atalk3.ogg", "atalk4.ogg"]
            },
            "tletingan": {
              "basePath": "./docs/assets/audio/sfx/voice/utterances/tletingan/",
              "prefix": "tv01_",
              "volume": 0.9,
              "laugh": "laugh.ogg",
              "cuss": "cuss.ogg",
              "ntalk": ["ntalk1.ogg", "ntalk2.ogg", "ntalk3.ogg", "ntalk4.ogg"],
              "htalk": ["htalk1.ogg", "htalk2.ogg", "htalk3.ogg", "htalk4.ogg"],
              "atalk": ["atalk1.ogg", "atalk2.ogg", "atalk3.ogg", "atalk4.ogg"]
            },
            "engh-sho": {
              "basePath": "./docs/assets/audio/sfx/voice/utterances/engh-sho/",
              "prefix": "ev01_",
              "volume": 0.9,
              "laugh": "laugh.ogg",
              "cuss": "cuss.ogg",
              "ntalk": ["ntalk1.ogg", "ntalk2.ogg", "ntalk3.ogg", "ntalk4.ogg"],
              "htalk": ["htalk1.ogg", "htalk2.ogg", "htalk3.ogg", "htalk4.ogg"],
              "atalk": ["atalk1.ogg", "atalk2.ogg", "atalk3.ogg", "atalk4.ogg"]
            }
          }
        }
      },
      "portrait": {
        "assetBase": "./docs/assets/",
        "configBase": "./docs/config/"
      },
      "pngPlaneAvatar": {
        "threeModuleUrl": "https://esm.sh/three@0.128.0",
        "orbitControlsModuleUrl": "https://esm.sh/three@0.128.0/examples/jsm/controls/OrbitControls.js?deps=three@0.128.0",
        "gltfExporterModuleUrl": "https://esm.sh/three@0.128.0/examples/jsm/exporters/GLTFExporter.js?deps=three@0.128.0",
        "modelWidth": 1,
        "worldModelWidth": 0.9,
        "worldAlphaTest": 0.01,
        "portraitScaleBySpecies": {
          "mao-ao": 1,
          "engh-sho": 0.95,
          "kenkari": 0.75,
          "rakakoan": 0.75,
          "tletingan": 0.85,
          "mashtzarr": 1
        },
        "childScaleMultiplier": 0.5,
        "childHeadScaleMultiplier": 0.72,
        "childWidthScaleMultiplier": 0.5,
        "childWidthConvergence": 0,
        "childHeightConvergence": 0,
        "ageConvergenceBasis": {
          "kenkari::male": { "width": 0.9696224616179756, "height": 0.5550434381505425 },
          "kenkari::female": { "width": 0.8497991980684372, "height": 0.540849858604301 },
          "tletingan::male": { "width": 0.8375803784301618, "height": 0.6805405883465624 },
          "tletingan::female": { "width": 0.6767649457715706, "height": 0.6804655536353906 },
          "nuhongan::male": { "width": 0.7538223405871456, "height": 0.479534602670523 },
          "nuhongan::female": { "width": 0.6090884511944136, "height": 0.464444545063745 },
          "longoran::male": { "width": 1.1335254454754855, "height": 1.8779456636097427 },
          "longoran::female": { "width": 1.0098315751889193, "height": 1.6430985614430558 },
          "engh-sho::male": { "width": 0.8597319159679382, "height": 1.042420302147298 },
          "engh-sho::female": { "width": 0.8331710925477905, "height": 0.949544713323638 },
          "mao-ao::male": { "width": 0.7348958356769922, "height": 1.1476766183143403 },
          "mao-ao::female": { "width": 0.7600999234077565, "height": 1.0154249588566326 },
          "mashtzarr::male": { "width": 1.8616541046813289, "height": 1.4214290267324174 },
          "mashtzarr::female": { "width": 1.5007338218950086, "height": 1.268080572571134 },
          "mammakhbuur::male": { "width": 2.125584813193112, "height": 1.6276546224831643 },
          "mammakhbuur::female": { "width": 1.7432524075132418, "height": 1.4441070506526013 },
          "harlyao::male": { "width": 1.1790609133274583, "height": 1.3041541000590617 },
          "boney-shinjimi-skeleton::male": { "width": 0.798821756996923, "height": 1.1212426704726737 },
          "harlyao-skeleton::male": { "width": 1.054444719235938, "height": 1.3741680451781164 },
          "harlyao-skeleton::female": { "width": 0.9049651979578888, "height": 1.218955139378385 },
          "mao-ao-skeleton::male": { "width": 0.6524776111150868, "height": 1.1240131828851787 },
          "maskbound-guardian::male": { "width": 0.798821756996923, "height": 1.1212426704726737 },
          "nohuknuk::male": { "width": 1.3769164495604855, "height": 0.820288969192702 },
          "omgurku::male": { "width": 1.2980853551199996, "height": 1.305671879109046 },
          "porakaneki::male": { "width": 1.1745833071632388, "height": 0.6478109905710577 }
        },
        "childMarkers": {
          "roles": ["child"],
          "tags": ["child"]
        },
        "groundShadow": {
          "radiusX": 0.34,
          "radiusZ": 0.22,
          "opacity": 0.28,
          "color": "#1b1712",
          "surfaceOffsetY": 0.018
        },
        "anchorZ": 0,
        "alphaTest": 0.001,
        "maskAlphaTest": 0.35,
        "backPlaneOffsetZ": 0.001,
        "portraitVerticalPlacement": {
          "default": 0.5,
          "kenkari": { "female": 0.51, "male": 0.475 },
          "rakakoan": { "female": 0.562, "male": 0.618 },
          "tletingan": { "male": 0.675, "female": 0.6 },
          "engh-sho": { "female": 0.8, "male": 0.88 },
          "mao-ao": { "female": 0.9, "male": 0.95 },
          "mashtzarr": { "male": 0.9, "female": 0.85 }
        },
        "proceduralFeet": {
          "enabled": true,
          "stanceWidthFraction": 0.16,
          "footHeightFraction": 0.11,
          "sizeBalanceMultiplier": 1.2,
          "referenceSpeedWorldUnitsPerSecond": 4.3,
          "stanceDrop": { "enabled": true, "heightFraction": 0.06 },
          "alphaThreshold": 8,
          "boneColorHex": "#D8C7A3",
          "keratinColorHex": "#44484D",
          "footScale": {
            "default": 1,
            "kenkari": { "female": 1, "male": 1 },
            "rakakoan": { "female": 1, "male": 1 },
            "tletingan": { "male": 1, "female": 1 },
            "engh-sho": { "female": 1, "male": 1 },
            "mao-ao": { "female": 1, "male": 1 },
            "mashtzarr": { "male": 1, "female": 1 }
          },
          "legBend": {
            "default": { "x": 0, "z": 0 },
            "kenkari": { "female": { "x": 0, "z": 0 }, "male": { "x": 0, "z": 0 } },
            "rakakoan": { "female": { "x": 0, "z": 0 }, "male": { "x": 0, "z": 0 } },
            "tletingan": { "male": { "x": 0, "z": 0 }, "female": { "x": 0, "z": 0 } },
            "engh-sho": { "female": { "x": 0, "z": 0 }, "male": { "x": 0, "z": 0 } },
            "mao-ao": { "female": { "x": 0, "z": 0 }, "male": { "x": 0, "z": 0 } },
            "mashtzarr": { "male": { "x": 0, "z": 0 }, "female": { "x": 0, "z": 0 } }
          },
          "species": {
            "mashtzarr": {
              "glb": "assets/models/feet/foot_pachyderm.glb",
              "materialRoles": { "Mat 1": "bone", "Mat 2": "body" }
            },
            "tletingan": {
              "glb": "assets/models/feet/foot_sloth.glb",
              "materialRoles": { "Mat 1": "bone", "Mat 2": "body" }
            },
            "mao-ao": {
              "glb": "assets/models/feet/foot_feline.glb",
              "materialRoles": { "Mat 1": "body" }
            },
            "engh-sho": {
              "glb": "assets/models/feet/foot_feline.glb",
              "materialRoles": { "Mat 1": "body" }
            }
          }
        },
        "behindView": {
          "headUrls": {
            "tletingan": {
              "male": "fightersprites/special_cases/head-behind_tl_m.png",
              "female": "fightersprites/special_cases/head-behind_tl_f.png"
            },
            "mao-ao": {
              "male": "fightersprites/special_cases/head-behind_mao_m.png",
              "female": "fightersprites/special_cases/head-behind_mao_f.png"
            },
            "engh-sho": {
              "male": "fightersprites/special_cases/head-behind_engh_m.png",
              "female": "fightersprites/special_cases/head-behind_engh_f.png"
            },
            "mashtzarr": {
              "male": "fightersprites/special_cases/head-behind_mashtz_m.png",
              "female": "fightersprites/special_cases/head-behind_mashtz_f.png"
            }
          },
          "layerReplacements": [
            {
              "urlIncludes": [
                "cosmetics/clothes/hat/tangedcirclet_m.png"
              ],
              "url": "cosmetics/clothes/hat/headband_behind_metal.png"
            },
            {
              "urlIncludes": [
                "cosmetics/clothes/hat/tl_tangedcirclet_m.png"
              ],
              "url": "cosmetics/clothes/hat/tl_headband_behind_metal.png"
            },
            {
              "urlIncludes": [
                "cosmetics/clothes/hat/tl_tangedcirclet_f.png"
              ],
              "url": "cosmetics/clothes/hat/tl_headband_behind_metal.png"
            },
            {
              "urlIncludes": [
                "cosmetics/clothes/hat/kenk_tangedcirclet_m.png"
              ],
              "url": "cosmetics/clothes/hat/kenk_headband_m_behind_metal.png"
            },
            {
              "urlIncludes": [
                "cosmetics/clothes/hat/kenk_tangedcirclet_f.png"
              ],
              "url": "cosmetics/clothes/hat/kenk_headband_f_behind_metal.png"
            },
            {
              "urlIncludes": [
                "cosmetics/clothes/hat/engh_tangedcirclet_m.png"
              ],
              "url": "cosmetics/clothes/hat/headband_behind_metal.png"
            },
            {
              "urlIncludes": [
                "cosmetics/clothes/hat/hskel_tangedcirclet_m.png"
              ],
              "url": "cosmetics/clothes/hat/headband_behind_metal.png"
            },
            {
              "urlIncludes": [
                "cosmetics/clothes/hat/hskel_tangedcirclet_f.png"
              ],
              "url": "cosmetics/clothes/hat/headband_behind_metal.png"
            },
            {
              "urlIncludes": [
                "cosmetics/clothes/hat/mashtz_tangedcirclet_m.png"
              ],
              "url": "cosmetics/clothes/hat/mashtz_headband_m_behind_metal.png"
            },
            {
              "idIncludes": ["snowgoggles"],
              "genderUrls": {
                "male": "cosmetics/appearance/engh-sho-m/snowgoggles-behind_m.png",
                "female": "cosmetics/appearance/engh-sho-f/snowgoggles-behind-f.png"
              }
            },
            {
              "idIncludes": ["braidcluster-r"],
              "url": "cosmetics/appearance/shared/braidcluster-R-behind.png"
            },
            {
              "hairSlot": "back",
              "idIncludes": ["longponytail", "long-ponytail", "ponytail"],
              "url": "cosmetics/appearance/shared/longponytail-behind.png"
            },
            {
              "hairSlot": "back",
              "idIncludes": ["splayedknot"],
              "url": "cosmetics/appearance/shared/splayedknot-behind.png"
            },
            {
              "_comment": "Fine hood's face-opening trim isn't visible from behind the head at all -- the single finehood-back sprite below stands in for the whole hood.",
              "idIncludes": ["fine-hood"],
              "urlIncludes": ["trim"],
              "hide": true
            },
            {
              "_comment": "Mashtzarr's exposed ear/tusk/trunk overlays are front-facing facial features with no behind-view art; the species' own finehood-back/facewrap sprite already bakes in whatever's visible from the back (e.g. the ears).",
              "urlIncludes": ["exposed_ear.png", "exposed_tusk.png", "exposed_trunk.png"],
              "hide": true
            },
            {
              "urlIncludes": ["cosmetics/clothes/hood/finehood-base_m.png"],
              "url": "cosmetics/clothes/hood/finehood-back_m.png"
            },
            {
              "urlIncludes": ["cosmetics/clothes/hood/finehood-base_f.png"],
              "url": "cosmetics/clothes/hood/finehood-back_f.png"
            },
            {
              "urlIncludes": ["cosmetics/clothes/hood/tl_finehood-base.png"],
              "url": "cosmetics/clothes/hood/tl_finehood-back_m.png"
            },
            {
              "urlIncludes": ["cosmetics/clothes/hood/kenk_finehood-base_m.png"],
              "url": "cosmetics/clothes/hood/kenk_finehood-back_m.png"
            },
            {
              "urlIncludes": ["cosmetics/clothes/hood/kenk_finehood-base_f.png"],
              "url": "cosmetics/clothes/hood/kenk_finehood-back_f.png"
            },
            {
              "urlIncludes": ["cosmetics/clothes/hood/engh_finehood_base_m.png"],
              "url": "cosmetics/clothes/hood/engh_finehood-back_m.png"
            },
            {
              "urlIncludes": ["cosmetics/clothes/hood/engh_finehood_base_f.png"],
              "url": "cosmetics/clothes/hood/engh_finehood-back_f.png"
            },
            {
              "urlIncludes": ["cosmetics/clothes/hood/mashtz_finehood-base_m.png"],
              "url": "cosmetics/clothes/hood/mashtz_finehood-back_m.png"
            },
            {
              "urlIncludes": ["cosmetics/clothes/hood/mashtz_finehood-base_f.png"],
              "url": "cosmetics/clothes/hood/mashtz_finehood-back_f.png"
            }
          ]
        },
        "previewPortraitCanvasSize": 200,
        "previewCameraFovDeg": 45,
        "previewCameraDistance": 3.2,
        "previewGridSize": 5,
        "previewGridDivisions": 10
      }
    },

    "npcPools": {
      "kumapirran-citizens": {
        "label": "Kumapirran Citizens"
      },
      "riverlands-bandits": {
        "label": "Riverlands Bandits",
        "speciesRestriction": ["mao-ao"],
        "genderWeights": { "male": 9, "female": 1 },
        "nicknames": [
          "Scratcher", "Fang", "Claw", "Prowl", "Slink", "Hiss", "Snarl", "Pounce", "Bristle",
          "Grim", "Dagger", "Thorn", "Lash", "Snap", "Rend", "Gash", "Notch", "Crook", "Hook",
          "Squall", "Murk", "Bog", "Muck", "Slick", "Drench",
          "Mudpaw", "Mudfoot", "Longtail", "Redtail", "Shorttail",
          "Two-Fingers", "Flatnose",
          "Bronze Claw", "Bronze Fang", "Bronze Tooth",
          "Bonecutter", "Gutripper", "Riverrat", "Mangrove", "Deadwood"
        ],
        "hoodImpliesTorso": "tankan_bodywrap",
        "cosmeticOverrides": {
          "M": {
            "weights": {
              "hat":        { "basic_headband": 55, "leather_headband": 25, "none": 15, "riverlandskasa_low": 3, "riverlandskasa_wide": 2 },
              "hood":       { "fine_hood": 25, "none": 75 },
              "torso":      { "bandolier1": 70, "none": 30 },
              "facialHair": { "wildbeard": 85, "none": 15 },
              "hairSide":   { "shoulder_length_drape": 30, "braid-R": 35, "braidcluster-R": 35, "none": 0 },
              "hairSideL":  { "braid-L": 90, "none": 10 }
            }
          },
          "F": {
            "weights": {
              "hat":       { "basic_headband": 55, "leather_headband": 25, "none": 15, "riverlandskasa_low": 3, "riverlandskasa_wide": 2 },
              "hood":      { "fine_hood": 25, "none": 75 },
              "torso":     { "bandolier1": 70, "none": 30 },
              "hairSide":  { "shoulder_length_drape": 30, "braid-R": 40, "braidcluster-R": 30, "none": 0 },
              "hairSideL": { "braid-L": 90, "none": 10 }
            }
          }
        },
        "clothingColorOverride": {
          "syncAcrossPieces": false,
          "range": {
            "choices": [
              { "weight": 4, "range": { "minH": -30, "maxH": 30, "stops": [
                { "h": -30, "sMin": 0.05, "sMax": 0.30, "vMin": 0.18, "vMax": 0.45 },
                { "h": 30,  "sMin": 0.05, "sMax": 0.30, "vMin": 0.18, "vMax": 0.45 }
              ]}},
              { "weight": 3, "range": { "minH": -90, "maxH": -30, "stops": [
                { "h": -90, "sMin": 0.04, "sMax": 0.25, "vMin": 0.15, "vMax": 0.42 },
                { "h": -30, "sMin": 0.04, "sMax": 0.25, "vMin": 0.15, "vMax": 0.42 }
              ]}},
              { "weight": 2, "range": { "minH": 30, "maxH": 80, "stops": [
                { "h": 30, "sMin": 0.03, "sMax": 0.18, "vMin": 0.20, "vMax": 0.48 },
                { "h": 80, "sMin": 0.03, "sMax": 0.18, "vMin": 0.20, "vMax": 0.48 }
              ]}},
              { "weight": 1, "range": { "minH": -180, "maxH": -90, "stops": [
                { "h": -180, "sMin": 0.03, "sMax": 0.20, "vMin": 0.15, "vMax": 0.40 },
                { "h": -90,  "sMin": 0.03, "sMax": 0.20, "vMin": 0.15, "vMax": 0.40 }
              ]}}
            ]
          }
        }
      }
    },

    "tables": [
      {
        "id": "riverlands-bandit-camp",
        "name": "Riverlands Bandit Camp",
        "tableLocation": "Riverlands Bandit Camp",
        "npcPoolId": "riverlands-bandits",
        "background": {
          "tabletopImageSrc": "./docs/assets/hud/tabletop.png"
        },
        "candlelight": {
          "radiusRefPx": 1200,
          "sources": [{
            "xPct": 0.5,
            "yPct": -0.45,
            "intensity": 0.77,
            "radiusMultiplier": 1.0,
            "flickerSpeed": 4.5,
            "turbulence": 1.2
          }],
          "backlitAlphaDefault": 0.14,
          "thevmenuOpacity": 0.3
        },
        "waterEffect": {
          "enabled": true,
          "grooveCoupling": 0.62,
          "grooveSensitivity": 0.00,
          "highPointFlow": 1.0,
          "highPointSensitivity": 0.55
        },
        "outdoor": {
          "cycleDurationMs": 480000,
          "phases": [
            { "t": 0.00, "name": "predawn",       "skyRgb": [8,   12,  28 ], "skyOpacity": 0.58, "rainIntensity": 0.00 },
            { "t": 0.10, "name": "dawn",          "skyRgb": [200, 100, 50 ], "skyOpacity": 0.15, "rainIntensity": 0.00 },
            { "t": 0.18, "name": "morningburst",  "skyRgb": [210, 220,205 ], "skyOpacity": 0.13, "rainIntensity": 0.80 },
            { "t": 0.30, "name": "clearbreak",    "skyRgb": [255, 225,140 ], "skyOpacity": 0.22, "rainIntensity": 0.05 },
            { "t": 0.40, "name": "midday",        "skyRgb": [255, 218,110 ], "skyOpacity": 0.28, "rainIntensity": 1.00 },
            { "t": 0.58, "name": "afternoonbreak","skyRgb": [255, 222,135 ], "skyOpacity": 0.20, "rainIntensity": 0.08 },
            { "t": 0.66, "name": "duskstorm",     "skyRgb": [225, 170,100 ], "skyOpacity": 0.18, "rainIntensity": 0.85 },
            { "t": 0.78, "name": "twilight",      "skyRgb": [70,  30, 110 ], "skyOpacity": 0.42, "rainIntensity": 0.15 },
            { "t": 0.90, "name": "night",         "skyRgb": [5,   12,  25 ], "skyOpacity": 0.60, "rainIntensity": 0.00 }
          ],
          "rain": { "maxDrops": 160, "angleRad": 0.18 },
          "lightning": { "avgIntervalMs": 22000, "onlyPhases": ["morningburst", "midday", "duskstorm"] }
        },
        "bgm": {
          "playlist": [
            "./docs/assets/audio/bgm/tankan_nocturne.mp3"
          ],
          "challenge": "./docs/assets/audio/bgm/challengeloop_placeholder.m4a"
        },
        "bgs": null,
        "speciesWeights": {
          "mao-ao": 1
        }
      },
      {
        "id": "injimis-underclub",
        "name": "Injimi's Underclub",
        "tableLocation": "Injimi's Underclub",
        "npcPoolId": "kumapirran-citizens",
        "unlockRequirement": "rotfang",
        "background": {
          "tabletopImageSrc": "./docs/assets/hud/tabletop.png"
        },
        "candlelight": {
          "radiusRefPx": 1200,
          "sources": [
            { "xPct": 0.0317708333, "yPct": 0.3333333333, "intensity": 0.77, "radiusMultiplier": 1, "flickerSpeed": 4.17, "turbulence": 1 },
            { "xPct": 1.18,         "yPct": 0.3333333333, "intensity": 0.77, "radiusMultiplier": 1, "flickerSpeed": 4.17, "turbulence": 1 }
          ],
          "backlitAlphaDefault": 0.14,
          "thevmenuOpacity": 0.35,
          "backlitBlurDefault": 0
        },
        "bgm": {
          "playlist": [
            "./docs/assets/audio/bgm/tankan_nocturne.mp3"
          ],
          "challenge": "./docs/assets/audio/bgm/challengeloop_placeholder.m4a"
        },
        "bgs": null,
        "speciesWeights": {
          "mao-ao":    1,
          "tletingan": 1,
          "kenkari":   1,
          "rakakoan":  1,
          "engh-sho":  1
        }
      }
    ],
    "activeTableId": "riverlands-bandit-camp"
  }
};

// Future Scratchbones-authored UI modes live under SCRATCHBONES_CONFIG.game.layout.
window.SCRATCHBONES_CONFIG.game.layout.mode = window.SCRATCHBONES_CONFIG.game.layout.mode || 'responsive';
window.SCRATCHBONES_CONFIG.game.layout.authored = window.SCRATCHBONES_CONFIG.game.layout.authored || {};
window.SCRATCHBONES_CONFIG.game.layout.fitter = window.SCRATCHBONES_CONFIG.game.layout.fitter || {};

// Most recent config-boundary cleanup: this file is now the authoritative Scratchbones-only config source.

// Rakako'an use Kenkari bodies with an exclusive upper-face eyepatch selection.
(() => {
  const game = window.SCRATCHBONES_CONFIG.game;
  const appearanceEditor = game.appearanceEditor = game.appearanceEditor || {};
  const species = appearanceEditor.species = appearanceEditor.species || {};
  const rakakoanEyepatches = [
    { id: 'appearance::Rakakoan_M::rakakoan_woven_eyepatch', label: 'Woven Eyepatch' },
    { id: 'appearance::Rakakoan_M::rakakoan_ragged_eyepatch', label: 'Ragged Eyepatch' },
    { id: 'appearance::Rakakoan_M::rakakoan_wrapped_eyepatch', label: 'Wrapped Eyepatch' }
  ];
  const rakakoanEyepatchesFemale = rakakoanEyepatches.map(option => ({
    ...option,
    id: option.id.replace('Rakakoan_M', 'Rakakoan_F')
  }));
  species.rakakoan = {
    label: "Rakako'an",
    parentSpecies: 'kenkari',
    genders: ['male', 'female'],
    swatchBase: '#7dc89a',
    male: {
      defaultCosmetics: { upperFace: 'appearance::Rakakoan_M::rakakoan_woven_eyepatch' },
      slots: [
        { slot: 'upperFace', label: 'Rakako\'an Eyepatch', options: rakakoanEyepatches },
        { slot: 'hairFront', label: 'Front Hair', options: [
          { id: null, label: 'None' },
          { id: 'appearance::Kenkari_M::kenk_forwardtuft_long', label: 'Forward Tuft (Long)' },
          { id: 'appearance::Kenkari_M::kenk_fowardtuft', label: 'Forward Tuft' }
        ]},
        { slot: 'hairBack', label: 'Back Hair', options: [
          { id: null, label: 'None' },
          { id: 'appearance::Kenkari_M::kenk_splayedknot_high_m', label: 'Splayed Knot (High)' },
          { id: 'appearance::Kenkari_M::kenk_splayedknot_low_m', label: 'Splayed Knot (Low)' }
        ]},
        { slot: 'hairSide', label: 'Side Hair (R)', options: [
          { id: null, label: 'None' },
          { id: 'appearance::Kenkari_M::kenk_braid-R_m', label: 'Braid (Right)' },
          { id: 'appearance::Kenkari_M::kenk_braidcluster-R_m', label: 'Braid Cluster (Right)' }
        ]},
        { slot: 'hairSideL', label: 'Side Hair (L)', options: [
          { id: null, label: 'None' },
          { id: 'appearance::Kenkari_M::kenk_braid-L_m', label: 'Braid (Left)' }
        ]},
        { slot: 'facialHair', label: 'Facial Hair', options: [
          { id: null, label: 'None' },
          { id: 'appearance::Kenkari_M::kenk_wildbeard', label: 'Wild Beard' },
          { id: 'appearance::Kenkari_M::kenk_grandbeard', label: 'Grand Beard' }
        ]}
      ],
      colorOptions: [
        { label: 'Jade', h: -20, s: 0.80, v: 0.00 },
        { label: 'Lime', h: -80, s: 0.90, v: 0.00 },
        { label: 'Teal', h: 40, s: 1.00, v: 0.10 },
        { label: 'Amethyst', h: 120, s: 0.90, v: 0.00 },
        { label: 'Fuchsia', h: 160, s: 0.80, v: -0.10 },
        { label: 'Ember', h: -120, s: 0.80, v: -0.10 },
        { label: 'Chartreuse', h: -40, s: 0.70, v: 0.10 },
        { label: 'Azure', h: 60, s: 0.90, v: 0.10 },
        { label: 'Red', h: -143, s: 1.00, v: 0.00 },
        { label: 'Orange', h: -113, s: 1.00, v: 0.10 },
        { label: 'Yellow', h: -83, s: 1.20, v: 0.25 },
        { label: 'Green', h: -23, s: 1.00, v: 0.05 },
        { label: 'Blue', h: 77, s: 1.00, v: 0.00 },
        { label: 'Brown', h: -113, s: 0.10, v: -0.38 }
      ]
    },
    female: {
      defaultCosmetics: { upperFace: 'appearance::Rakakoan_F::rakakoan_woven_eyepatch' },
      slots: [
        { slot: 'upperFace', label: 'Rakako\'an Eyepatch', options: rakakoanEyepatchesFemale },
        { slot: 'hairBack', label: 'Back Hair', options: [
          { id: null, label: 'None' },
          { id: 'appearance::Kenkari_F::kenk_longponytail_f', label: 'Long Ponytail' },
          { id: 'appearance::Kenkari_F::kenk_splayedknot_high_f', label: 'Splayed Knot (High)' },
          { id: 'appearance::Kenkari_F::kenk_splayedknot_low_f', label: 'Splayed Knot (Low)' }
        ]},
        { slot: 'hairSide', label: 'Side Hair (R)', options: [
          { id: null, label: 'None' },
          { id: 'appearance::Kenkari_F::kenk_braid-R_f', label: 'Braid (Right)' },
          { id: 'appearance::Kenkari_F::kenk_braidcluster-R_f', label: 'Braid Cluster (Right)' }
        ]},
        { slot: 'hairSideL', label: 'Side Hair (L)', options: [
          { id: null, label: 'None' },
          { id: 'appearance::Kenkari_F::kenk_braid-L_f', label: 'Braid (Left)' }
        ]}
      ],
      colorOptions: [
        { label: 'Ember', h: -115, s: 0.20, v: 0.05 },
        { label: 'Copper', h: -105, s: 0.25, v: 0.10 },
        { label: 'Gold', h: -92, s: 0.40, v: 0.15 },
        { label: 'Honey', h: -80, s: 0.45, v: 0.20 },
        { label: 'Yellow', h: -75, s: 0.50, v: 0.20 },
        { label: 'Saffron', h: -65, s: 0.52, v: 0.15 },
        { label: 'Chartreuse', h: -53, s: 0.58, v: 0.05 },
        { label: 'Lime', h: -42, s: 0.62, v: 0.00 },
        { label: 'Spring', h: -32, s: 0.68, v: 0.05 },
        { label: 'Umber', h: -100, s: -0.30, v: -0.40 },
        { label: 'Ochre', h: -80, s: -0.20, v: -0.25 },
        { label: 'Straw', h: -65, s: -0.10, v: -0.15 }
      ]
    }
  };
  game.portrait = game.portrait || {};
  game.portrait.cosmetics = game.portrait.cosmetics || {};
  game.portrait.cosmetics.defaultTintColors = {
    ...(game.portrait.cosmetics.defaultTintColors || {}),
    rakakoan_woven_eyepatch: { UPPER_FACE: { h: -106, s: -0.25, v: -0.62 } },
    rakakoan_ragged_eyepatch: { UPPER_FACE: { h: -170.5, s: -1, v: -0.308 } },
    rakakoan_wrapped_eyepatch: { UPPER_FACE: { h: -178, s: -1, v: 0.221 } }
  };
  game.collections = game.collections || {};
  game.collections.appearanceSlots = [
    ...(game.collections.appearanceSlots || []),
    {
      key: 'upperFace',
      slot: 'upperFace',
      label: 'Upper Face',
      species: ['rakakoan'],
      tintKeys: ['UPPER_FACE'],
      dyeGroup: 'cloth'
    }
  ];
})();
// Discrete body choices shared by character creation and the NPC Appearance editor.
(() => {
  const appearanceEditor = window.SCRATCHBONES_CONFIG.game.appearanceEditor;
  const bodyPalettes = appearanceEditor.bodyPalettes = {
  "mao-ao": {
    "male": [
      {
        "label": "Color 1",
        "h": -70,
        "s": -0.8,
        "v": -0.55
      },
      {
        "label": "Color 2",
        "h": -40,
        "s": -0.7,
        "v": -0.45
      },
      {
        "label": "Color 3",
        "h": 0,
        "s": -0.7,
        "v": -0.3
      },
      {
        "label": "Color 4",
        "h": 30,
        "s": -0.6,
        "v": -0.15
      },
      {
        "label": "Color 5",
        "h": 10,
        "s": -0.9,
        "v": 0.25
      },
      {
        "label": "Color 6",
        "h": 0,
        "s": -0.9,
        "v": -0.85
      },
      {
        "label": "Color 7",
        "h": -113,
        "s": -0.45,
        "v": -0.45
      },
      {
        "label": "Color 8",
        "h": -143,
        "s": -0.4,
        "v": -0.4
      },
      {
        "label": "Color 9",
        "h": -113,
        "s": -0.35,
        "v": -0.25
      },
      {
        "label": "Color 10",
        "h": -83,
        "s": -0.45,
        "v": -0.2
      },
      {
        "label": "Color 11",
        "h": -23,
        "s": -0.55,
        "v": -0.25
      },
      {
        "label": "Color 12",
        "h": 77,
        "s": -0.75,
        "v": -0.2
      }
    ],
    "female": [
      {
        "label": "Color 1",
        "h": -70,
        "s": -0.8,
        "v": -0.55
      },
      {
        "label": "Color 2",
        "h": -40,
        "s": -0.7,
        "v": -0.45
      },
      {
        "label": "Color 3",
        "h": 0,
        "s": -0.7,
        "v": -0.3
      },
      {
        "label": "Color 4",
        "h": 30,
        "s": -0.6,
        "v": -0.15
      },
      {
        "label": "Color 5",
        "h": 10,
        "s": -0.9,
        "v": 0.25
      },
      {
        "label": "Color 6",
        "h": 0,
        "s": -0.9,
        "v": -0.85
      },
      {
        "label": "Color 7",
        "h": -113,
        "s": -0.45,
        "v": -0.45
      },
      {
        "label": "Color 8",
        "h": -143,
        "s": -0.4,
        "v": -0.4
      },
      {
        "label": "Color 9",
        "h": -113,
        "s": -0.35,
        "v": -0.25
      },
      {
        "label": "Color 10",
        "h": -83,
        "s": -0.45,
        "v": -0.2
      },
      {
        "label": "Color 11",
        "h": -23,
        "s": -0.55,
        "v": -0.25
      },
      {
        "label": "Color 12",
        "h": 77,
        "s": -0.75,
        "v": -0.2
      }
    ]
  },
  "tletingan": {
    "male": [
      {
        "label": "Color 1",
        "h": -105,
        "s": -0.47,
        "v": -0.35
      },
      {
        "label": "Color 2",
        "h": -95,
        "s": -0.4586,
        "v": -0.3443
      },
      {
        "label": "Color 3",
        "h": -85,
        "s": -0.4471,
        "v": -0.3386
      },
      {
        "label": "Color 4",
        "h": -75,
        "s": -0.4357,
        "v": -0.3329
      },
      {
        "label": "Color 5",
        "h": -65,
        "s": -0.44,
        "v": -0.33
      },
      {
        "label": "Color 6",
        "h": -55,
        "s": -0.46,
        "v": -0.33
      },
      {
        "label": "Color 7",
        "h": -45,
        "s": -0.48,
        "v": -0.33
      },
      {
        "label": "Color 8",
        "h": -35,
        "s": -0.5,
        "v": -0.33
      },
      {
        "label": "Color 9",
        "h": -25,
        "s": -0.52,
        "v": -0.3362
      },
      {
        "label": "Color 10",
        "h": -15,
        "s": -0.54,
        "v": -0.3425
      },
      {
        "label": "Color 11",
        "h": -5,
        "s": -0.56,
        "v": -0.3488
      },
      {
        "label": "Color 12",
        "h": 5,
        "s": -0.58,
        "v": -0.355
      }
    ],
    "female": [
      {
        "label": "Color 1",
        "h": -105,
        "s": -0.47,
        "v": -0.35
      },
      {
        "label": "Color 2",
        "h": -95,
        "s": -0.4586,
        "v": -0.3443
      },
      {
        "label": "Color 3",
        "h": -85,
        "s": -0.4471,
        "v": -0.3386
      },
      {
        "label": "Color 4",
        "h": -75,
        "s": -0.4357,
        "v": -0.3329
      },
      {
        "label": "Color 5",
        "h": -65,
        "s": -0.44,
        "v": -0.33
      },
      {
        "label": "Color 6",
        "h": -55,
        "s": -0.46,
        "v": -0.33
      },
      {
        "label": "Color 7",
        "h": -45,
        "s": -0.48,
        "v": -0.33
      },
      {
        "label": "Color 8",
        "h": -35,
        "s": -0.5,
        "v": -0.33
      },
      {
        "label": "Color 9",
        "h": -25,
        "s": -0.52,
        "v": -0.3362
      },
      {
        "label": "Color 10",
        "h": -15,
        "s": -0.54,
        "v": -0.3425
      },
      {
        "label": "Color 11",
        "h": -5,
        "s": -0.56,
        "v": -0.3488
      },
      {
        "label": "Color 12",
        "h": 5,
        "s": -0.58,
        "v": -0.355
      }
    ]
  },
  "kenkari": {
    "male": [
      {
        "label": "Color 1",
        "h": -180,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 2",
        "h": -147.2727,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 3",
        "h": -114.5455,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 4",
        "h": -81.8182,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 5",
        "h": -49.0909,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 6",
        "h": -16.3636,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 7",
        "h": 16.3636,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 8",
        "h": 49.0909,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 9",
        "h": 81.8182,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 10",
        "h": 114.5455,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 11",
        "h": 147.2727,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 12",
        "h": 180,
        "s": 0.925,
        "v": -0.02
      }
    ],
    "female": [
      {
        "label": "Color 1",
        "h": -118,
        "s": -0.375,
        "v": -0.285
      },
      {
        "label": "Color 2",
        "h": -109.8182,
        "s": -0.3494,
        "v": -0.2756
      },
      {
        "label": "Color 3",
        "h": -101.6364,
        "s": -0.3239,
        "v": -0.2662
      },
      {
        "label": "Color 4",
        "h": -93.4545,
        "s": -0.2983,
        "v": -0.2569
      },
      {
        "label": "Color 5",
        "h": -85.2727,
        "s": -0.2727,
        "v": -0.2475
      },
      {
        "label": "Color 6",
        "h": -77.0909,
        "s": -0.2472,
        "v": -0.2381
      },
      {
        "label": "Color 7",
        "h": -68.9091,
        "s": -0.2218,
        "v": -0.2282
      },
      {
        "label": "Color 8",
        "h": -60.7273,
        "s": -0.1974,
        "v": -0.2145
      },
      {
        "label": "Color 9",
        "h": -52.5455,
        "s": -0.1731,
        "v": -0.2009
      },
      {
        "label": "Color 10",
        "h": -44.3636,
        "s": -0.1487,
        "v": -0.1873
      },
      {
        "label": "Color 11",
        "h": -36.1818,
        "s": -0.1244,
        "v": -0.1736
      },
      {
        "label": "Color 12",
        "h": -28,
        "s": -0.1,
        "v": -0.16
      }
    ]
  },
  "rakakoan": {
    "male": [
      {
        "label": "Color 1",
        "h": -180,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 2",
        "h": -147.2727,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 3",
        "h": -114.5455,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 4",
        "h": -81.8182,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 5",
        "h": -49.0909,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 6",
        "h": -16.3636,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 7",
        "h": 16.3636,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 8",
        "h": 49.0909,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 9",
        "h": 81.8182,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 10",
        "h": 114.5455,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 11",
        "h": 147.2727,
        "s": 0.925,
        "v": -0.02
      },
      {
        "label": "Color 12",
        "h": 180,
        "s": 0.925,
        "v": -0.02
      }
    ],
    "female": [
      {
        "label": "Color 1",
        "h": -118,
        "s": -0.375,
        "v": -0.285
      },
      {
        "label": "Color 2",
        "h": -109.8182,
        "s": -0.3494,
        "v": -0.2756
      },
      {
        "label": "Color 3",
        "h": -101.6364,
        "s": -0.3239,
        "v": -0.2662
      },
      {
        "label": "Color 4",
        "h": -93.4545,
        "s": -0.2983,
        "v": -0.2569
      },
      {
        "label": "Color 5",
        "h": -85.2727,
        "s": -0.2727,
        "v": -0.2475
      },
      {
        "label": "Color 6",
        "h": -77.0909,
        "s": -0.2472,
        "v": -0.2381
      },
      {
        "label": "Color 7",
        "h": -68.9091,
        "s": -0.2218,
        "v": -0.2282
      },
      {
        "label": "Color 8",
        "h": -60.7273,
        "s": -0.1974,
        "v": -0.2145
      },
      {
        "label": "Color 9",
        "h": -52.5455,
        "s": -0.1731,
        "v": -0.2009
      },
      {
        "label": "Color 10",
        "h": -44.3636,
        "s": -0.1487,
        "v": -0.1873
      },
      {
        "label": "Color 11",
        "h": -36.1818,
        "s": -0.1244,
        "v": -0.1736
      },
      {
        "label": "Color 12",
        "h": -28,
        "s": -0.1,
        "v": -0.16
      }
    ]
  },
  "engh-sho": {
    "male": [
      {
        "label": "Color 1",
        "h": -70,
        "s": -0.8,
        "v": -0.55
      },
      {
        "label": "Color 2",
        "h": -40,
        "s": -0.7,
        "v": -0.45
      },
      {
        "label": "Color 3",
        "h": 0,
        "s": -0.7,
        "v": -0.3
      },
      {
        "label": "Color 4",
        "h": 30,
        "s": -0.6,
        "v": -0.15
      },
      {
        "label": "Color 5",
        "h": 10,
        "s": -0.9,
        "v": 0.25
      },
      {
        "label": "Color 6",
        "h": 0,
        "s": -0.9,
        "v": -0.85
      },
      {
        "label": "Color 7",
        "h": -113,
        "s": -0.45,
        "v": -0.45
      },
      {
        "label": "Color 8",
        "h": -143,
        "s": -0.4,
        "v": -0.4
      },
      {
        "label": "Color 9",
        "h": -113,
        "s": -0.35,
        "v": -0.25
      },
      {
        "label": "Color 10",
        "h": -83,
        "s": -0.45,
        "v": -0.2
      },
      {
        "label": "Color 11",
        "h": -23,
        "s": -0.55,
        "v": -0.25
      },
      {
        "label": "Color 12",
        "h": 77,
        "s": -0.75,
        "v": -0.2
      }
    ],
    "female": [
      {
        "label": "Color 1",
        "h": -70,
        "s": -0.8,
        "v": -0.55
      },
      {
        "label": "Color 2",
        "h": -40,
        "s": -0.7,
        "v": -0.45
      },
      {
        "label": "Color 3",
        "h": 0,
        "s": -0.7,
        "v": -0.3
      },
      {
        "label": "Color 4",
        "h": 30,
        "s": -0.6,
        "v": -0.15
      },
      {
        "label": "Color 5",
        "h": 10,
        "s": -0.9,
        "v": 0.25
      },
      {
        "label": "Color 6",
        "h": 0,
        "s": -0.9,
        "v": -0.85
      },
      {
        "label": "Color 7",
        "h": -113,
        "s": -0.45,
        "v": -0.45
      },
      {
        "label": "Color 8",
        "h": -143,
        "s": -0.4,
        "v": -0.4
      },
      {
        "label": "Color 9",
        "h": -113,
        "s": -0.35,
        "v": -0.25
      },
      {
        "label": "Color 10",
        "h": -83,
        "s": -0.45,
        "v": -0.2
      },
      {
        "label": "Color 11",
        "h": -23,
        "s": -0.55,
        "v": -0.25
      },
      {
        "label": "Color 12",
        "h": 77,
        "s": -0.75,
        "v": -0.2
      }
    ]
  },
  "mashtzarr": {
    "male": [
      {
        "label": "Color 1",
        "h": -70,
        "s": -0.8,
        "v": -0.55
      },
      {
        "label": "Color 2",
        "h": -40,
        "s": -0.7,
        "v": -0.45
      },
      {
        "label": "Color 3",
        "h": 0,
        "s": -0.7,
        "v": -0.3
      },
      {
        "label": "Color 4",
        "h": 30,
        "s": -0.6,
        "v": -0.15
      },
      {
        "label": "Color 5",
        "h": 10,
        "s": -0.9,
        "v": 0.25
      },
      {
        "label": "Color 6",
        "h": 0,
        "s": -0.9,
        "v": -0.85
      },
      {
        "label": "Color 7",
        "h": -113,
        "s": -0.45,
        "v": -0.45
      },
      {
        "label": "Color 8",
        "h": -143,
        "s": -0.4,
        "v": -0.4
      },
      {
        "label": "Color 9",
        "h": -113,
        "s": -0.35,
        "v": -0.25
      },
      {
        "label": "Color 10",
        "h": -83,
        "s": -0.45,
        "v": -0.2
      },
      {
        "label": "Color 11",
        "h": -23,
        "s": -0.55,
        "v": -0.25
      },
      {
        "label": "Color 12",
        "h": 77,
        "s": -0.75,
        "v": -0.2
      }
    ],
    "female": [
      {
        "label": "Color 1",
        "h": -70,
        "s": -0.8,
        "v": -0.55
      },
      {
        "label": "Color 2",
        "h": -40,
        "s": -0.7,
        "v": -0.45
      },
      {
        "label": "Color 3",
        "h": 0,
        "s": -0.7,
        "v": -0.3
      },
      {
        "label": "Color 4",
        "h": 30,
        "s": -0.6,
        "v": -0.15
      },
      {
        "label": "Color 5",
        "h": 10,
        "s": -0.9,
        "v": 0.25
      },
      {
        "label": "Color 6",
        "h": 0,
        "s": -0.9,
        "v": -0.85
      },
      {
        "label": "Color 7",
        "h": -113,
        "s": -0.45,
        "v": -0.45
      },
      {
        "label": "Color 8",
        "h": -143,
        "s": -0.4,
        "v": -0.4
      },
      {
        "label": "Color 9",
        "h": -113,
        "s": -0.35,
        "v": -0.25
      },
      {
        "label": "Color 10",
        "h": -83,
        "s": -0.45,
        "v": -0.2
      },
      {
        "label": "Color 11",
        "h": -23,
        "s": -0.55,
        "v": -0.25
      },
      {
        "label": "Color 12",
        "h": 77,
        "s": -0.75,
        "v": -0.2
      }
    ]
  }
};
  const speciesMetadata = {
    'mao-ao': { label: 'Mao-ao', swatchBase: '#7dc89a' },
    tletingan: { label: 'Tletingan', swatchBase: '#7dc89a' },
    kenkari: { label: 'Kenkari', swatchBase: '#7dc89a' },
    'engh-sho': { label: 'Engh-sho', swatchBase: '#7dc89a' },
    mashtzarr: { label: 'Mashtzarr', swatchBase: '#7dc89a' },
    rakakoan: { label: "Rakako'an", swatchBase: '#7dc89a', parentSpecies: 'kenkari' }
  };
  for (const [speciesId, genders] of Object.entries(bodyPalettes)) {
    const metadata = speciesMetadata[speciesId] || { label: speciesId, swatchBase: '#7dc89a' };
    const species = appearanceEditor.species[speciesId] ||= { ...metadata };
    species.genders = Object.keys(genders);
    for (const [gender, options] of Object.entries(genders)) {
      const genderConfig = species[gender] ||= {};
      genderConfig.colorOptions = options;
    }
  }
  window.applyHobunjiColorConfig = (colorConfig) => {
    const palettes = colorConfig?.bodyPalettes;
    if (palettes && typeof palettes === 'object') {
      appearanceEditor.bodyPalettes = palettes;
      for (const [speciesId, genders] of Object.entries(palettes)) {
        const species = appearanceEditor.species[speciesId];
        if (!species) continue;
        for (const [gender, options] of Object.entries(genders || {})) {
          if (species[gender] && Array.isArray(options)) species[gender].colorOptions = options;
        }
      }
    }
    const catalog = window.SCRATCHBONES_CONFIG.game.dyes?.catalog;
    if (!Array.isArray(colorConfig?.dyeHsl) || !Array.isArray(catalog)) return;
    const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));
    const hslToHex = ({ h, s, l }) => {
      const hue = ((Number(h) % 360) + 360) % 360;
      const sat = clamp(s, 0, 100) / 100;
      const light = clamp(l, 0, 100) / 100;
      const c = (1 - Math.abs(2 * light - 1)) * sat;
      const x = c * (1 - Math.abs((hue / 60) % 2 - 1));
      const m = light - c / 2;
      const rgb = hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x]
        : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
      return '#' + rgb.map(channel => Math.round((channel + m) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
    };
    const byId = new Map(colorConfig.dyeHsl.map(entry => [entry.id, entry]));
    for (const dye of catalog) {
      const override = byId.get(dye.id);
      if (!override?.hsl) continue;
      dye.hsl = { ...override.hsl };
      dye.hex = hslToHex(override.hsl);
    }
  };
})();

(function applyScratchbonesCssConfig(root) {
  const clampToCss = (clamp) => {
    const minPx = Number(clamp?.minPx);
    const vmin = Number(clamp?.vmin);
    const maxPx = Number(clamp?.maxPx);
    if (![minPx, vmin, maxPx].every(Number.isFinite)) return '';
    return `clamp(${minPx}px, ${vmin}vmin, ${maxPx}px)`;
  };

  const controls = root.SCRATCHBONES_CONFIG?.game?.mobileControls || {};
  const rootStyle = root.document?.documentElement?.style;
  if (!rootStyle) return;

  for (const key of ['actionArch', 'outerArch']) {
    const entry = controls[key];
    const cssVar = entry?.cssVar;
    const radiusCss = clampToCss(entry?.radiusClamp);
    if (cssVar && radiusCss) rootStyle.setProperty(cssVar, radiusCss);
  }
})(window);

// Material finishes share the existing dye catalog and collection. One policy
// serves equipment, crafting, merchant stock, portraits and enemy loot.
(function configureMaterialDyes(root) {
  'use strict';
  const config = root.SCRATCHBONES_CONFIG.game.dyes; // Canonical dye and unlock metadata.
  const groups = {
    varnish: { label: 'Varnishes', singular: 'Varnish', starter: 'honey', shades: [
      ['pale_tan','Pale Tan','#D8BA87'], ['honey','Honey','#BF9050'], ['amber','Amber','#AC7138'],
      ['warm_brown','Warm Brown','#8B5534'], ['reddish_brown','Reddish Brown','#80432E'],
      ['dark_brown','Dark Brown','#594032'], ['gray_brown','Gray Brown','#918477'], ['near_black','Near Black','#302724'],
      // Exact matches for the game's wood colors. Farm wood finishes (also the farm shingle options), farm-specializations.js:
      ['weathered_wood','Weathered Wood','#7D7355'], ['honey_wood','Honey Wood','#A7804C'], ['dark_heartwood','Dark Heartwood','#604632'],
      ['pale_wood','Pale Wood','#BCAA82'], ['russet_wood','Russet Wood','#895940'],
      // Town shingles, carved porch/fence wood, log walls:
      ['town_shingle','Town Shingle','#0E0D06'], ['carved_wood','Carved Wood','#635544'], ['olive_log','Olive Log','#6E5E30'],
      // Bark, vine and blossom-stem finishes (also the House Editor shingle palette):
      ['dark_bark','Dark Bark','#4A3B33'], ['vine_green','Vine Green','#3A5F3A'], ['blossom_stem','Blossom Stem','#4B9A62'],
      // Furniture, festival and Maskbound woods:
      ['workshop_wood','Workshop Wood','#8B6540'], ['festival_wood','Festival Wood','#906344'],
      ['maskbound_wood','Maskbound Wood','#59533E'], ['maskbound_heartwood','Maskbound Heartwood','#493426']
    ] },
    fiber: { label: 'Fibers', singular: 'Fiber', starter: 'golden', shades: [
      ['cream','Cream','#E4D8B4'], ['golden','Golden','#CEB16D'], ['khaki','Khaki','#AF9A64'],
      ['yellow_green','Yellow Green','#8D9B60'], ['ochre','Ochre','#9A8653'], ['olive','Olive','#65764A'],
      ['ash_gray','Ash Gray','#8A8776'], ['dark_tan','Dark Tan','#665744']
    ] },
    leather: { label: 'Leathers', singular: 'Leather', starter: 'tan', shades: [
      ['pale_beige','Pale Beige','#D6BD99'], ['buff','Buff','#C4A377'], ['tan','Tan','#AC8052'],
      ['russet','Russet','#985D3D'], ['rich_brown','Rich Brown','#814829'], ['dark_brown','Dark Brown','#533829'],
      ['gray','Gray','#8C8375'], ['black','Black','#302B27']
    ] }
  }; // Natural shades, never named for species.
  config.materialDropChances = { tree_felled: .18, herb_picked: .08, wild_plant_picked: .08, crop_harvested: .04, creature_killed: .12 }; // Per completed player action.
  config.materialMysteryPools = Object.entries(groups).map(([group, def]) => ({
    id: group, group, label: 'Mystery ' + def.singular, hueFamilies: [],
    description: 'Grants one unowned ' + def.singular.toLowerCase() + ' shade.'
  })); // Distinct from existing mystery-dye treasure and shop pools.
  for (const [group, def] of Object.entries(groups)) {
    config.categories.push({ id: group, label: def.label });
    for (const [index, [key, name, hex]] of def.shades.entries()) {
      const id = 'dye:' + group.toUpperCase() + ':' + key;
      const starter = key === def.starter;
      config.catalog.push({
        id, label: name + ' ' + def.singular, group, dyeSlot: group.toUpperCase(), dyeCategory: group,
        hueFamily: def.label, hueFamilyId: group, color: {}, hex, neutral: false,
        acquisition: starter ? 'starter' : 'mystery', mysteryPools: starter ? [] : [group], sortOrder: 200 + index
      });
      if (starter) config.starterDyeIds.push(id);
    }
  }
  const tintForSlot = { hat: 'HAT', mask: 'MASK', torso: 'TORSO', hood: 'HOOD', overwear: 'CLOTH', pants: 'PANTS', pauldron: 'PAULDRON' }; // Clothing tint namespace.
  function cosmeticId(item) {
    const id = String(typeof item === 'string' ? item : item?.baseCosmeticId || item?.cosmeticId || item?.id || '');
    return String(root.canonicalRiverlandKasaId?.(id) || id).toLowerCase(); // Match legacy variant IDs as well as current shop IDs.
  }
  const catalogById = new Map(config.catalog.map(dye => [dye.id, dye])); // Reused by normalization; no full catalog scan for every wardrobe channel.
  function lookup(id) {
    return catalogById.get(id) || catalogById.get(config.legacyDyeMigrations?.[id]) || null;
  }
  function groupFor(item, channel = 'A') {
    if (!['A','PRIMARY','HAT','MASK','TORSO'].includes(String(channel).toUpperCase())) return 'cloth';
    const id = cosmeticId(item);
    if (/^(festivalmask_|hachutu_binding_mask)/.test(id) || /(?:^|::)(?:kenk_)?bowlkasa$/.test(id) || /(?:^|::)old_highlands_kasa$/.test(id)) return 'varnish';
    if (/(?:^|::)(?:kenk_)?riverlandskasa_(?:low|tight|wide)$/.test(id)) return 'fiber';
    if (/(?:^|::)leather_headband$/.test(id) || /(?:^|::)bandolier1$/.test(id)) return 'leather';
    return 'cloth';
  }
  function palette(group = 'cloth', catalog = config.catalog) { return catalog.filter(dye => (dye.group || 'cloth') === group); }
  function defaultFor(group) { return palette(group).find(dye => dye.acquisition === 'starter') || null; }
  function accepts(item, channel, dye) { return !!dye && (dye.group || 'cloth') === groupFor(item, channel); }
  function hexChannels(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return null;
    return [1,3,5].map(i => parseInt(hex.slice(i, i + 2), 16));
  }
  function resolve(item, channel, color, seed = '') {
    const group = groupFor(item, channel); // Legacy shades map to nearest natural finish.
    const id = typeof color === 'string' ? color : color?.dyeId || color?.id;
    const old = lookup(id);
    if (old && accepts(item, channel, old)) return old;
    if (group === 'cloth' && (!old || (old.group || 'cloth') === 'cloth')) return old || null;
    const options = palette(group);
    const rgb = hexChannels(color?.hex || old?.hex || (typeof color === 'string' ? color : null));
    if (rgb) {
      let nearest = null, distance = Infinity;
      for (const dye of options) {
        const candidate = hexChannels(dye.hex);
        if (!candidate) continue;
        const score = candidate.reduce((sum, component, i) => sum + (component - rgb[i]) ** 2, 0);
        if (score < distance) { nearest = dye; distance = score; }
      }
      if (nearest) return nearest;
    }
    if (seed && options.length) {
      let hash = 2166136261;
      for (const letter of String(seed)) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
      return options[(hash >>> 0) % options.length];
    }
    return defaultFor(group);
  }
  function colorOf(dye) { return dye ? { ...(dye.color || {}), hex: dye.hex, dyeId: dye.id, label: dye.label } : null; }
  function normalizeItem(item, seed = '') {
    if (!item || item.materialKind === 'metal' || item.dyeable === false) return false;
    const oldLabel = item.colorA?.label;
    let changed = false; // Migrate invalid colors, without introducing new B/C channels on one-color articles.
    for (const channel of ['A','B','C']) {
      const key = 'color' + channel;
      const current = item[key];
      const group = groupFor(item, channel);
      const old = lookup(typeof current === 'string' ? current : current?.dyeId); // Fast lookup preserves ordinary cloth/custom descriptors.
      if (group === 'cloth' && (!old || (old.group || 'cloth') === 'cloth')) continue;
      const dye = resolve(item, channel, current, seed);
      if (!dye || (current?.dyeId === dye.id && current.hex === dye.hex && current.label === dye.label)) continue;
      item[key] = colorOf(dye);
      changed = true;
    }
    if (!changed) return false;
    if (item.baseLabel && (!item.label || item.label === item.baseLabel || (oldLabel && item.label.startsWith(oldLabel)))) {
      item.label = (item.colorA?.label || '') + (item.colorB?.label ? ' & ' + item.colorB.label : '') + ' ' + item.baseLabel;
    }
    return true;
  }
  function normalizeRoster(roster) {
    if (!roster) return roster;
    const original = roster.appliedDyes || {}; // Read-only source; never mutate an authored record.
    let dyes = original;
    const equipped = roster.equippedCosmetics || [];
    const shop = root.SCRATCHBONES_CONFIG.game.account?.shopCatalog || [];
    const active = new Map(); // Match portrait preview's catalog-first single winner per slot, even for legacy double-equipped hats.
    for (const rawId of equipped) {
      const id = root.canonicalRiverlandKasaId?.(rawId) || rawId;
      const catalogIndex = shop.findIndex(entry => entry.id === id);
      const group = groupFor(id);
      const slot = roster.cosmeticSlots?.[rawId] || roster.cosmeticSlots?.[id] || shop[catalogIndex]?.category
        || (group !== 'cloth' ? (/mask/.test(id) ? 'mask' : /bandolier/.test(id) ? 'torso' : 'hat') : null);
      if (!tintForSlot[slot]) continue;
      const priority = catalogIndex < 0 ? Infinity : catalogIndex;
      if (!active.has(slot) || priority < active.get(slot).priority) active.set(slot, { id, rawId, priority });
    }
    for (const [slot, {id,rawId}] of active) {
      const baseKey = tintForSlot[slot];
      const seed = (roster.id || roster.appearance?.randomSeed || roster.name || '') + ':' + rawId;
      for (const channel of ['A','B','C']) {
        const key = baseKey + (channel === 'A' ? '' : '_' + channel);
        const color = original[key] || roster.appearance?.bodyColors?.[key];
        const old = lookup(original[key]);
        if (groupFor(id, channel) === 'cloth' && (!old || (old.group || 'cloth') === 'cloth')) continue; // Preserve unrelated authored colors.
        const dye = resolve(id, channel, color, seed);
        if (dye && original[key] !== dye.id) {
          if (dyes === original) dyes = { ...original };
          dyes[key] = dye.id;
        }
      }
    }
    return dyes === original ? roster : { ...roster, appliedDyes: dyes };
  }
  root.ClothingDyeGroups = Object.freeze({ groupFor, palette, defaultFor, accepts, resolve, colorOf, normalizeItem, normalizeRoster,
    labelFor: group => groups[group]?.label || 'Dyes',
    starterIds: () => config.starterDyeIds.filter(id => !id.startsWith('dye:CLOTH:'))
  });
})(window);
