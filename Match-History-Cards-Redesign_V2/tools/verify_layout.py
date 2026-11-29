"""Audit the shipped CSS at artwork resolution; export pixel diffs, not a Panorama simulation.

Requires Pillow and the locally installed Radiance / VALVEOracle fonts. No game tools.
The CSS reader supports the descendant/class/ID rules used by these card templates.
"""
import argparse
import json
import re
from pathlib import Path
import xml.etree.ElementTree as ET
from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageStat

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / 'panorama/images/match_cards_v2'
STYLESHEET = (ROOT / 'panorama/styles/match_cards_v2.css').read_text(encoding='utf8')
NATIVE_CSS = (ROOT / 'tests/reference/native_match_shared.css').read_text(encoding='utf8')
CASES = [
    ('large_ns_abrams', 'large', 'abrams', 'not_scored', False),
    ('large_win_danny', 'large', 'danny', 'win', False),
    ('large_loss_nurse_harrow', 'large', 'nurse_harrow', 'loss', True),
    ('mini_win_solomon', 'mini', 'solomon', 'win', False),
    ('mini_loss_nurse_harrow', 'mini', 'nurse_harrow', 'loss', False),
    ('mini_ns_rat_king', 'mini', 'rat_king', 'not_scored', False),
]


def css_rules():
    source = re.sub(r'/\*.*?\*/', '', NATIVE_CSS + '\n' + STYLESHEET, flags=re.S)
    rules = []
    for selectors, body in re.findall(r'([^{}]+)\{([^{}]*)\}', source):
        props = {}
        for key, value in re.findall(r'([\w-]+)\s*:\s*([^;]+);', body):
            props[key] = value.strip()
            if key in ('margin', 'padding'):
                parts = value.split()
                values = {1: parts * 4, 2: parts * 2, 3: parts + parts[1:2], 4: parts}.get(len(parts))
                if values:
                    for side, item in zip(('top', 'right', 'bottom', 'left'), values):
                        props[key + '-' + side] = item
        for selector in selectors.split(','):
            selector = selector.strip()
            if ':' in selector:
                continue
            specificity = (selector.count('#'), selector.count('.'), len(re.findall(r'(?:^|\s)[A-Za-z]\w*', selector)))
            rules.append((selector.split(), specificity, props))
    return rules


def styles_for(tree):
    parents = {child: parent for parent in tree.iter() for child in parent}
    rules = css_rules()
    def part_matches(node, part):
        tag = re.match(r'^\w+', part)
        return ((not tag or node.tag == tag[0])
                and all(value in node.get('class', '').split() for value in re.findall(r'\.([\w-]+)', part))
                and all(value == node.get('id') for value in re.findall(r'#([\w-]+)', part)))
    def matches(node, parts):
        if not part_matches(node, parts[-1]):
            return False
        ancestor = parents.get(node)
        for part in reversed(parts[:-1]):
            while ancestor is not None and not part_matches(ancestor, part):
                ancestor = parents.get(ancestor)
            if ancestor is None:
                return False
            ancestor = parents.get(ancestor)
        return True
    computed = {}
    for node in tree.iter():
        inherited = computed.get(parents.get(node), {})
        props = {key: value for key, value in inherited.items() if key.startswith('font-') or key in ('color', 'text-align')}
        winners = {}
        for order, (parts, specificity, declarations) in enumerate(rules):
            if matches(node, parts):
                for key, value in declarations.items():
                    rank = (*specificity, order)
                    if key not in winners or rank >= winners[key]:
                        props[key], winners[key] = value, rank
        computed[node] = props
    return computed, parents


def pixels(value):
    assert value.endswith('px'), f'Expected explicit pixel geometry, got {value}'
    return float(value[:-2]) * 2


def area_box(style, size):
    width, height = pixels(style['width']), pixels(style['height'])
    x = size[0] - width - pixels(style.get('margin-right', '0px')) if style.get('horizontal-align') == 'right' else pixels(style.get('margin-left', '0px'))
    y = size[1] - height - pixels(style.get('margin-bottom', '0px')) if style.get('vertical-align') == 'bottom' else pixels(style.get('margin-top', '0px'))
    return tuple(int(value) if value.is_integer() else value for value in (x, y, width, height))


def asset_path(value):
    match = re.search(r'images/(match_cards_v2/[^"\')]+)\.vtex', value)
    assert match, f'Expected a namespaced card asset: {value}'
    return ROOT / 'panorama/images' / (match[1] + '.png')


def font_for(style, size, fonts):
    family = style['font-family']
    assert family in ('sans', 'Radiance', 'RadianceCards', 'oracle', 'VALVEOracle'), f'Unverified font family: {family}; do not substitute Radiance silently'
    if family == 'RadianceCards':
        font_file = ROOT / 'panorama/fonts/radiancecards-bold.otf'
        if font_file.exists():
            return ImageFont.truetype(str(font_file), size)
    file = 'valveoracle-semibold.ttf' if family in ('oracle', 'VALVEOracle') else 'radiance-' + ('semibold' if style['font-weight'] == 'semi-bold' else 'bold') + '.otf'
    return ImageFont.truetype(str(fonts / file), size)


def build_scene(kind, hero, state, brawl=False, overrides=None, fonts=Path('C:/Windows/Fonts')):
    template = 'small' if kind == 'mini' else 'large'
    tree = ET.parse(ROOT / f'panorama/layout/citadel_match_history_block_{template}.xml').getroot()[-1]
    tree.set('class', tree.get('class') + ' MCV2HasArt ' + state + (' GameModeBrawl' if brawl else ''))
    styles, parents = styles_for(tree)
    size = (int(pixels(styles[tree]['width'])), int(pixels(styles[tree]['height'])))
    def background(layer_id):
        panel = tree.find(f"./Panel[@id='{layer_id}']")
        style = styles[panel]
        assert style['background-size'] == '100% 100%' and style['background-repeat'] == 'no-repeat'
        return asset_path(style['background-image'])

    layers = [background('MCV2CardBg'), ART / ('mini' if kind == 'mini' else 'heroes') / (hero + '.png')]
    if kind == 'large':
        layers.append(ART / 'signs' / (hero + '.png'))
        layers.extend(background(layer_id) for layer_id in ('MCV2ResultPlank', 'MCV2ModeTimePlank', 'MCV2ScorePlank'))
    image = Image.new('RGBA', size)
    for file in layers:
        with Image.open(file) as layer:
            assert layer.size == size, (file, layer.size, size)
            image.alpha_composite(layer.convert('RGBA'))
    artwork = image.copy()
    values = {'{s:match_mode}': 'Street Brawl' if brawl else 'Standard',
              '{g:citadel_match_time:match_duration}': '07:43',
              '{g:citadel_match_time:streetbrawl_avg_round_time} AVG': '07:43 AVG',
              '{t:s:t:m:match_start_time}': '09.10.2026 00:19',
              '{s:game_networth_label}': '184K',
              '{d:streetbrawl_score_player_team}-{d:streetbrawl_score_opponent_team}': '2-3'}
    values.update(overrides or {})
    def visible(node):
        while node is not None:
            if styles[node].get('visibility') == 'collapse' or styles[node].get('opacity') == '0':
                return False
            node = parents.get(node)
        return True
    fields = {}
    names = {'resultArea':'result', 'modeArea':'mode', 'durationArea':'duration', 'dateArea':'date', 'scoreArea':'score'}
    for area in tree.iter():
        name = next((names[key] for key in area.get('class', '').split() if key in names), None)
        if not name or not visible(area):
            continue
        assert styles[area].get('flow-children', 'none') == 'none', f'{name}: flowing children ignore panel centering'
        for label in area:
            if label.tag != 'Label' or not visible(label):
                continue
            style = styles[label]
            assert style.get('width') == 'fit-children' and style.get('horizontal-align') == 'center' and style.get('text-overflow') == 'clip', f'{name}: center the intrinsic Label without font shrinking'
            box = area_box(styles[area], size)
            text = values.get(label.get('text'), label.get('text'))
            assert '{' not in text, f'Unresolved fixture binding: {text}'
            font_size = int(pixels(style['font-size']))
            font = font_for(style, font_size, fonts)
            natural_height = sum(font.getmetrics())
            overflow = styles[area].get('overflow', 'squish squish').split()
            assert overflow[-1] == 'noclip', f'{name}: text area must retain its intrinsic line box (got {overflow})'
            assert style.get('height') == 'fit-children', f'{name}: fixed label height can shrink the font'
            assert font.getlength(text) <= box[2], f'{name}: fixture text exceeds its area; this tool does not emulate native text clipping'
            top_aligned = style.get('vertical-align') == 'top'
            ImageDraw.Draw(image).text((box[0]+box[2]/2, box[1] if top_aligned else box[1]+box[3]/2), text,
                                      font=font, fill=style['color'], anchor='ma' if top_aligned else 'mm')
            fields[name] = {'box': box, 'text': text, 'font_size': font_size, 'family': style['font-family'], 'resolved_family': font.getname()[0], 'weight': style['font-weight'], 'color': style['color'], 'natural_line_box_height': natural_height}
    return {'image': image, 'artwork': artwork, 'fields': fields, 'layers': [str(file) for file in layers]}


def validate_sources():
    sets = [{file.stem for file in (ART / folder).glob('*.png')} for folder in ('heroes', 'mini', 'signs')]
    assert len(sets[0]) == 44 and sets[0] == sets[1] == sets[2], 'Every hero needs all three assets'
    script = (ROOT / 'panorama/scripts/match_cards_v2.js').read_text(encoding='utf8')
    mapped = set(re.findall(r'\b\d+: \'([a-z_]+)\'', script))
    assert mapped == sets[0], ('Runtime asset coverage', mapped ^ sets[0])
    for file in ART.rglob('*.png'):
        expected = (120, 264) if file.parent.name == 'mini' or file.stem.endswith('_mini') else (550, 272)
        with Image.open(file) as image:
            assert image.size == expected, (file, image.size)
    for file in (ROOT / 'panorama/layout').glob('*.xml'):
        tree = ET.parse(file)
        for card in tree.iter():
            if 'MCV2Card' not in card.get('class', '').split():
                continue
            ids = [node.get('id') for node in card.iter() if node.get('id')]
            assert len(ids) == len(set(ids)), ('Duplicate IDs', file)
            assert {'MCV2HeroID', 'MCV2HeroArt', 'HeroImage', 'Overlay'} <= set(ids), file
        for include in tree.findall('.//include'):
            resource = include.get('src').removeprefix('s2r://')
            resource = resource.replace('.vjs', '.js').replace('.vcss', '.css')
            if 'match_cards_v2' in resource:
                assert (ROOT / resource).exists(), resource
    for value in re.findall(r'url\(([^)]+)\)', STYLESHEET):
        if 'match_cards_v2/' in value:
            assert asset_path(value).exists(), value
    assert not (ROOT / 'panorama/layout/citadel_db_page_profile.xml').exists(), 'Do not replace the profile page owned by other mods'
    for file in (ROOT / 'panorama/layout').glob('*.xml'):
        tree = ET.parse(file)
        for node in tree.iter('Image'):
            if 'MCV2Layer' in node.get('class', '').split():
                assert node.get('scaling') == 'stretch-to-fit-preserve-aspect', ('Cropping image layer', file, node.get('id'))


def compare(scene, reference):
    assert reference.size == scene['image'].size, f'Card crop must be {scene["image"].size}, got {reference.size}'
    difference = ImageChops.difference(scene['image'].convert('RGB'), reference.convert('RGB'))
    art_diff = ImageChops.difference(scene['artwork'].convert('RGB'), reference.convert('RGB'))
    draw = ImageDraw.Draw(art_diff)
    for field in scene['fields'].values():
        x, y, width, height = field['box']
        draw.rectangle((x, y, x+width-1, y+height-1), fill=0)
    stat = ImageStat.Stat(art_diff)
    text_metrics = {}
    for name, field in scene['fields'].items():
        actual = ink_bbox(scene['image'], scene['artwork'], field)
        expected = ink_bbox(reference, scene['artwork'], field)
        delta = [round((actual[i]+actual[i+2]-expected[i]-expected[i+2])/2, 2) for i in (0, 1)] if actual and expected else None
        text_metrics[name] = {'reference_ink_bbox': expected, 'rendered_ink_bbox': actual, 'center_delta_xy': delta}
    return {'artwork_mean_absolute_error_rgb': [round(value, 4) for value in stat.mean],
            'artwork_changed_pixels': sum(value != (0, 0, 0) for value in art_diff.get_flattened_data()),
            'full_mean_absolute_error_rgb': [round(value, 4) for value in ImageStat.Stat(difference).mean],
            'text_ink': text_metrics}, difference


def ink_bbox(image, artwork, field):
    x, y, width, height = map(int, field['box'])
    box = (x, y, x+width, y+height)
    color = tuple(int(field['color'][i:i+2], 16) for i in (1, 3, 5))
    candidates = {index for index, (pixel, base) in enumerate(zip(image.convert('RGB').crop(box).get_flattened_data(), artwork.convert('RGB').crop(box).get_flattened_data()))
                  if max(abs(pixel[i]-color[i]) for i in range(3)) <= 8 and max(abs(pixel[i]-base[i]) for i in range(3)) > 12}
    bounds = []
    while candidates:
        first = candidates.pop()
        queue, component = [first], [first]
        while queue:
            current = queue.pop()
            cx, cy = current % width, current // width
            for nx in range(max(0, cx-1), min(width, cx+2)):
                for ny in range(max(0, cy-1), min(height, cy+2)):
                    point = ny*width+nx
                    if point in candidates:
                        candidates.remove(point); queue.append(point); component.append(point)
        xs, ys = [point % width for point in component], [point // width for point in component]
        left, top, right, bottom = min(xs), min(ys), max(xs)+1, max(ys)+1
        if left == 0 or top == 0 or right == width or bottom == height or bottom-top < max(3, field['font_size']*0.2):
            continue
        bounds.append((left, top, right, bottom))
    return [min(b[0] for b in bounds)+x, min(b[1] for b in bounds)+y,
            max(b[2] for b in bounds)+x, max(b[3] for b in bounds)+y] if bounds else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--fonts', type=Path, default=Path('C:/Windows/Fonts'))
    parser.add_argument('--screenshot', type=Path, help='Optional 2x card crop to compare instead of a supplied reference')
    parser.add_argument('--case', choices=[case[0] for case in CASES])
    parser.add_argument('--crop', help='Optional x,y,width,height rectangle in --screenshot')
    args = parser.parse_args()
    if args.screenshot and not args.case:
        parser.error('--screenshot requires --case')
    if args.crop and not args.screenshot:
        parser.error('--crop requires --screenshot')
    validate_sources()
    args.output.mkdir(parents=True, exist_ok=True)
    report, previews = {}, []
    for name, kind, hero, state, brawl in CASES:
        if args.case and name != args.case:
            continue
        overrides = {'{s:match_mode}':'Street Brawl', '{g:citadel_match_time:match_duration}':'07:43 AVG'} if kind == 'large' and not brawl else {}
        if name == 'large_ns_abrams':
            overrides['{s:game_networth_label}'] = '184k'
        scene = build_scene(kind, hero, state, brawl, overrides, args.fonts)
        reference = Image.open(args.screenshot or ROOT / 'tests/reference' / (name+'.png')).convert('RGBA')
        if args.crop:
            x, y, width, height = map(int, args.crop.split(','))
            reference = reference.crop((x, y, x+width, y+height))
        metrics, diff = compare(scene, reference)
        report[name] = {**metrics, 'fields': scene['fields']}
        scene['image'].save(args.output / (name+'.png'))
        diff.point(lambda value: min(255, value*4)).save(args.output / (name+'_diff_x4.png'))
        geometry = scene['image'].copy()
        pen = ImageDraw.Draw(geometry)
        for field in scene['fields'].values():
            x,y,width,height = field['box']
            pen.rectangle((x,y,x+width-1,y+height-1), outline='#ff00ff')
        geometry.save(args.output / (name+'_geometry.png'))
        previews.append((reference, scene['image']))
    sheet = Image.new('RGB', (1100, 272*len(previews)), '#202020')
    for index, (reference, actual) in enumerate(previews):
        sheet.paste(reference.convert('RGB'), (0, index*272))
        sheet.paste(actual.convert('RGB'), (550, index*272))
    sheet.save(args.output / 'comparison.png')
    (args.output / 'report.json').write_text(json.dumps(report, indent=2), encoding='utf8')
    print(f'PASS: source audit; exported {len(report)} comparisons to {args.output}')
    for name, metrics in report.items():
        print(name, 'artwork RGB MAE:', metrics['artwork_mean_absolute_error_rgb'])
    print('Pixel residuals are measurements, not a pass assertion. Native font rasterization/layout/FPS still need the game.')


if __name__ == '__main__':
    main()
