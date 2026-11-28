# Spellscape

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-prmichaelsen-9b5de5?logo=buymeacoffee&logoColor=white)](https://buymeacoffee.com/prmichaelsen)

MTG Arena deck viewer for the web. Paste an Arena decklist and see it
laid out like Arena's deck builder — columns by mana value, stacked
cards, quantity badges, sideboard panel.

**Live:** https://prmichaelsen.github.io/spellscape/

## Usage

1. Visit https://prmichaelsen.github.io/spellscape/
2. Paste an MTG Arena export (Deck Builder → Share → Export to Arena)
3. Click **Load Deck** (or just paste — it loads automatically)

The URL updates to encode your deck — share the link to share the deck.

## Format

Standard Arena export:

```
Deck
4 Lightning Strike
4 Lightning Strike (FDN) 196
16 Mountain

Sideboard
4 Negate
```

Commander, Companion, About/Name sections are also handled.

## Support

If Spellscape is useful to you, consider buying me a coffee:
[buymeacoffee.com/prmichaelsen](https://buymeacoffee.com/prmichaelsen)

## Notes

- Card data and images from [Scryfall](https://scryfall.com)
- No backend — all card fetches happen directly from your browser
- Spellscape is unofficial Fan Content permitted under the
  [Fan Content Policy](https://company.wizards.com/en/legal/fancontentpolicy).
  Not approved/endorsed by Wizards. Portions of the materials used are
  property of Wizards of the Coast. ©Wizards of the Coast LLC.
