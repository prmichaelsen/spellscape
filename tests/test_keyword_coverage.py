"""
Regression guard: every entry in Scryfall's three keyword catalogs must
have a definition in data/keywords.json.

Failure means a card could display a keyword ability (e.g. a new mechanic
just added to Scryfall's catalogs) with no explanation in the preview panel.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_keyword_coverage.py -v

Two test layers:
  test_keyword_has_definition — offline, checks the known snapshot of catalog entries
  test_live_catalog_coverage  — online, fetches live Scryfall catalogs and re-checks

The offline snapshot is refreshed from live catalogs as part of CI maintenance.
"""

import json
import os
import urllib.request

import pytest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KEYWORDS_PATH = os.path.join(REPO_ROOT, "data", "keywords.json")

HEADERS = {"User-Agent": "Spellscape/1.0 (keyword-coverage-test)"}

CATALOG_URLS = [
    "https://api.scryfall.com/catalog/keyword-abilities",
    "https://api.scryfall.com/catalog/keyword-actions",
    "https://api.scryfall.com/catalog/ability-words",
]

# Snapshot of Scryfall catalog entries as of 2026-11-29.
# Used for offline testing; update when Scryfall adds new keywords.
_SNAPSHOT: list[tuple[str, str]] = [
    # keyword-abilities
    *[("keyword-abilities", k) for k in [
        "Living weapon", "Jump-start", "Commander ninjutsu", "Legendary landwalk",
        "Nonbasic landwalk", "Megamorph", "Haunt", "Forecast", "Graft", "Fortify",
        "Frenzy", "Gravestorm", "Hideaway", "Level Up", "Infect", "Reach", "Rampage",
        "Phasing", "Multikicker", "Morph", "Provoke", "Modular", "Ninjutsu",
        "Replicate", "Recover", "Poisonous", "Reinforce", "Persist", "Retrace",
        "Rebound", "Miracle", "Overload", "Outlast", "Prowess", "Renown", "Myriad",
        "Shroud", "Trample", "Vigilance", "Soulshift", "Splice", "Transmute",
        "Ripple", "Vanishing", "Transfigure", "Wither", "Soulbond", "Unleash",
        "Ascend", "Assist", "Afterlife", "Companion", "Fabricate", "Embalm",
        "Escape", "Fuse", "Menace", "Ingest", "Melee", "Improvise", "Mentor",
        "Partner", "Mutate", "Scavenge", "Tribute", "Surge", "Skulk", "Riot",
        "Spectacle", "Forestwalk", "Islandwalk", "Mountainwalk", "Double strike",
        "Cumulative upkeep", "First strike", "Encore", "Deathtouch", "Defender",
        "Amplify", "Affinity", "Bushido", "Convoke", "Bloodthirst", "Absorb",
        "Aura Swap", "Changeling", "Conspire", "Cascade", "Annihilator",
        "Battle Cry", "Cipher", "Bestow", "Dash", "Awaken", "Crew", "Aftermath",
        "Afflict", "Flanking", "Foretell", "Fading", "Eternalize", "Entwine",
        "Epic", "Dredge", "Delve", "Evoke", "Exalted", "Evolve", "Extort",
        "Dethrone", "Exploit", "Devoid", "Emerge", "Escalate", "Flying", "Haste",
        "Hexproof", "Indestructible", "Intimidate", "Lifelink", "Horsemanship",
        "Kicker", "Madness", "Swampwalk", "Desertwalk", "Craft", "Plainswalk",
        "Split second", "Augment", "Double agenda", "Reconfigure", "Ward",
        "Partner with", "Nightbound", "Decayed", "Disturb", "Squad", "Enlist",
        "Read Ahead", "Ravenous", "Blitz", "Offering", "Suspend", "Living metal",
        "Backup", "Banding", "Hidden agenda", "For Mirrodin!", "Friends forever",
        "Casualty", "Protection", "Compleated", "Enchant", "Flash", "Boast",
        "Landwalk", "Typecycling", "Demonstrate", "Sunburst", "Flashback",
        "Cycling", "Buyback", "Hexproof from", "Landcycling",
        "More Than Meets the Eye", "Cleave", "Champion", "Specialize", "Training",
        "Prototype", "Toxic", "Unearth", "Intensity", "Disguise", "Slivercycling",
        "Plainscycling", "Swampcycling", "Basic landcycling", "Islandcycling",
        "Mountaincycling", "Forestcycling", "Wizardcycling", "Bargain",
        "Doctor's companion", "Choose a background", "Echo", "Umbra armor",
        "Freerunning", "Spree", "Saddle", "Shadow", "Warp", "Station", "Devour",
        "Undaunted", "Gift", "Offspring", "Impending", "Harmonize", "Exhaust",
        "Max speed", "Tiered", "Mobilize", "Double team", "Job select", "Mayhem",
        "Web-slinging", "Prowl", "Solved", "Sneak", "Increment", "Paradigm",
        "Teamwork", "Storm", "Fear", "Storied", "Beam me up", "Firebending",
        "Power-up", "Halflingcycling", "Equip", "Affinitycycling", "Daybound",
        "Undying",
    ]],
    # keyword-actions
    *[("keyword-actions", k) for k in [
        "Scry", "Seek", "Heal", "Activate", "Attach", "Cast", "Counter", "Create",
        "Destroy", "Discard", "Exchange", "Exile", "Adapt", "Support", "Play",
        "Reveal", "Sacrifice", "Shuffle", "Tap", "Untap", "Vote", "Time Travel",
        "Goad", "Transform", "Surveil", "Planeswalk", "Empower Jace", "Mill",
        "Learn", "Connive", "Venture into the dungeon", "Regenerate",
        "Open an Attraction", "Food", "Discover", "Abandon", "Explore", "Treasure",
        "Roll to Visit Your Attractions", "Set in motion", "Fateseal", "Manifest",
        "Populate", "Detain", "Investigate", "Monstrosity", "Clash", "Incubate",
        "Proliferate", "Meld", "Fight", "Bolster", "Assemble", "Conjure", "Cloak",
        "Suspect", "Collect evidence", "Role token", "Plot", "Harness",
        "Draft from a spellbook", "Heist", "Forage", "Manifest dread", "Endure",
        "Prepared", "Incorporate", "Exert", "Convert", "Waterbend", "Airbend",
        "Earthbend", "Blight", "Assimilate", "Behold", "Double", "Triple",
        "Face a dilemma", "Amass", "Recruit",
    ]],
    # ability-words
    *[("ability-words", k) for k in [
        "Eerie", "Battalion", "Bloodrush", "Channel", "Chroma", "Cohort",
        "Constellation", "Converge", "Delirium", "Domain", "Fateful hour",
        "Ferocious", "Formidable", "Grandeur", "Hellbent", "Heroic", "Imprint",
        "Inspired", "Join forces", "Kinship", "Landfall", "Lieutenant",
        "Metalcraft", "Morbid", "Parley", "Radiance", "Raid", "Rally",
        "Spell mastery", "Strive", "Sweep", "Tempting offer", "Threshold",
        "Will of the council", "Adamant", "Addendum", "Council's dilemma",
        "Eminence", "Enrage", "Hero's Reward", "Kinfall", "Landship", "Legacy",
        "Revolt", "Underdog", "Undergrowth", "Void", "Descend",
        "Fathomless descent", "Magecraft", "Pack tactics", "Coven", "Alliance",
        "Corrupted", "Secret council", "Actualize", "Celebration", "Paradox",
        "Disappear", "Will of the Planeswalkers", "Survival", "Flurry", "Valiant",
        "Strange new worlds", "Start your engines!", "Renew", "Repartee", "Opus",
        "Infusion", "Covercast", "Seek out", "Vivid", "Battlefront", "Federation",
    ]],
]


def _load_keywords() -> dict:
    with open(KEYWORDS_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


@pytest.mark.parametrize("catalog,keyword", _SNAPSHOT)
def test_keyword_has_definition(catalog: str, keyword: str):
    """Every snapshot catalog keyword has a definition in data/keywords.json."""
    kw_data = _load_keywords()
    assert keyword in kw_data, (
        f"'{keyword}' from catalog '{catalog}' has no entry in "
        "data/keywords.json. Add a definition and icon for it."
    )
    entry = kw_data[keyword]
    assert entry.get("def"), (
        f"'{keyword}' in data/keywords.json has an empty or missing 'def' field."
    )


def test_live_catalog_coverage():
    """Live Scryfall catalogs: every entry has a definition (network test)."""
    try:
        live_entries: list[tuple[str, str]] = []
        for url in CATALOG_URLS:
            label = url.split("/")[-1]
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read())
            for name in data["data"]:
                live_entries.append((label, name))
    except Exception as exc:
        pytest.skip(f"Could not fetch live Scryfall catalogs: {exc}")

    kw_data = _load_keywords()
    missing = [
        f"{cat}/{kw}"
        for (cat, kw) in live_entries
        if kw not in kw_data or not kw_data[kw].get("def")
    ]
    assert not missing, (
        f"{len(missing)} keyword(s) missing from data/keywords.json:\n"
        + "\n".join(f"  {m}" for m in missing)
        + "\nAdd definitions for new keywords."
    )
