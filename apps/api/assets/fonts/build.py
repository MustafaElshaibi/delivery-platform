"""Makes the report fonts of this folder from the console's own Readex Pro (README.md).

Usage: python3 build.py <folder with readex-pro-{arabic,latin,latin-ext}-wght-normal.woff2>
Needs fontTools and brotli; neither is a dependency of the project.
"""

import sys
import tempfile
import unicodedata
from pathlib import Path

from fontTools.merge import Merger
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

SOURCE = Path(sys.argv[1])
HERE = Path(__file__).parent
FORMS = {"<isolated>": None, "<initial>": "init", "<medial>": "medi", "<final>": "fina"}
LAM = 0x644


def substitutions(font):
    """Glyph substitutions and ligatures by OpenType feature."""
    table, single, ligatures = font["GSUB"].table, {}, {}
    for record in table.FeatureList.FeatureRecord:
        for index in record.Feature.LookupListIndex:
            for sub in table.LookupList.Lookup[index].SubTable:
                sub = getattr(sub, "ExtSubTable", sub)
                if hasattr(sub, "mapping"):
                    single.setdefault(record.FeatureTag, {}).update(sub.mapping)
                for first, found in getattr(sub, "ligatures", {}).items():
                    for one in found:
                        key = (first, *one.Component)
                        ligatures.setdefault(record.FeatureTag, {})[key] = one.LigGlyph
    return single, ligatures


def joined_forms(font):
    """The presentation forms of Unicode, each pointed at the glyph the font would join to."""
    single, ligatures = substitutions(font)
    letters, forms = font.getBestCmap(), {}
    for code in [*range(0xFB50, 0xFDFF), *range(0xFE70, 0xFEFD)]:
        parts = unicodedata.decomposition(chr(code)).split()
        if not parts or parts[0] not in FORMS:
            continue
        feature = FORMS[parts[0]]
        base = [int(part, 16) for part in parts[1:]]
        if not all(letter in letters for letter in base):
            continue
        glyphs = [letters[letter] for letter in base]
        if len(base) == 1:
            forms[code] = single[feature].get(glyphs[0], glyphs[0]) if feature else glyphs[0]
        elif len(base) == 2 and base[0] == LAM:
            lam = single["medi" if feature else "init"][glyphs[0]]
            alef = single["fina"].get(glyphs[1], glyphs[1])
            found = ligatures["rlig"]
            # Other pairs with lam (lam-jeem) are drawn as two letters.
            glyph = found.get((lam, alef)) or found.get((lam, glyphs[1]))
            if glyph:
                forms[code] = glyph
    return forms


def make(weight, style, folder):
    paths = []
    for script in ["arabic", "latin", "latin-ext"]:
        font = TTFont(SOURCE / f"readex-pro-{script}-wght-normal.woff2")
        font.flavor = None
        font = instantiateVariableFont(font, {"wght": weight})
        extra = joined_forms(font) if script == "arabic" else {}
        for table in ["GSUB", "GPOS", "GDEF", "STAT", "DSIG", "avar", "MVAR", "HVAR"]:
            if table in font:
                del font[table]
        for cmap in font["cmap"].tables:
            if cmap.isUnicode():
                cmap.cmap.update(extra)
        paths.append(str(Path(folder) / f"{script}.ttf"))
        font.save(paths[-1])
    merged = Merger().merge(paths)
    names = merged["name"]
    names.names = [n for n in names.names if n.nameID in (0, 1, 2, 3, 4, 5, 6, 13, 14)]
    postscript = f"ReadexProReport-{style}"
    for name_id, text in {
        1: "Readex Pro Report",
        2: style,
        3: postscript,
        4: f"Readex Pro Report {style}",
        6: postscript,
    }.items():
        names.setName(text, name_id, 3, 1, 0x409)
    merged["post"].formatType = 3.0
    merged.save(HERE / f"ReadexPro-{style}.ttf")


for weight, style in [(400, "Regular"), (700, "Bold")]:
    with tempfile.TemporaryDirectory() as folder:
        make(weight, style, folder)
