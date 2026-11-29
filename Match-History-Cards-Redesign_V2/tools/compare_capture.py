"""Compare a real card crop without stretching away its layout errors."""
import argparse
import json
import re
from pathlib import Path
from PIL import Image, ImageDraw
from verify_layout import ROOT, ET, area_box, styles_for, build_scene, compare, validate_sources


def audit_native_log(path):
    """Check observed panel geometry; never infer glyph alignment from CSS."""
    captures = {}
    for line in Path(path).read_text(encoding='utf-8-sig').splitlines():
        if '[MCV2_NATIVE_LAYOUT]' not in line:
            continue
        record = json.loads(line.split('[MCV2_NATIVE_LAYOUT]', 1)[1].strip())
        captures.setdefault(record['capture'], []).append(record)
    if not captures:
        raise ValueError('No complete native capture (begin/end) in log')
    key, rows = list(captures.items())[-1]
    if rows[0].get('event') != 'begin' or rows[-1].get('event') != 'end':
        raise ValueError('Latest native capture is incomplete; refusing an older result')
    errors, frames, labels, area_bounds = [], [], [], []
    node_for = lambda role: next((row.get('node') for row in rows if row.get('role') == role), None)
    card, viewport = node_for('card'), node_for('miniContainer')
    if not card or not viewport:
        raise ValueError('Native capture is missing the card or mini container')
    if (card['layoutWidth'], card['layoutHeight']) != (275, 136):
        errors.append('large frame is not 275x136')
    left = viewport['position']['x']
    right = left + viewport['layoutWidth']
    width = viewport['layoutWidth']
    if width not in (415, 360) or viewport['layoutHeight'] != 136:
        errors.append('unexpected native mini viewport; expected 415x136 or 360x136')
    clip = ((viewport.get('styleGetter') or {}).get('clip') or '').strip()
    values = re.fullmatch(r'rect\(\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)', clip)
    if not values:
        errors.append('mini viewport render clip was not captured')
    else:
        top, end, bottom, start = map(float, values.groups())
        edge = min(width, max(0, (width+5)//70*70-5))
        if (top, bottom, start) != (0, 100, 0) or abs(width*end/100-edge) > 1:
            errors.append('mini viewport render clip does not end after complete frames')
        right = left + width*end/100
    areas = {(row.get('role'), row.get('index')): row['node'] for row in rows
             if row.get('role') in ('area', 'miniArea') and row.get('node')}
    template = ET.parse(ROOT / 'panorama/layout/citadel_match_history_block_large.xml').getroot()[-1]
    computed, _ = styles_for(template)
    for row in rows:
        node, role = row.get('node'), row.get('role')
        if not node or not node.get('visible'):
            continue
        if role == 'area':
            index = row['index']
            if index >= len(template) or 'MCV2Area' not in template[index].get('class', '').split():
                errors.append(f'unknown large text area at child {index}')
                continue
            expected = [value/2 for value in area_box(computed[template[index]], (550, 272))]
            actual = [node['position']['x']-card['position']['x'], node['position']['y']-card['position']['y'],
                      node['layoutWidth'], node['layoutHeight']]
            area_bounds.append({'index': index, 'actual': actual, 'expected': expected})
            if any(abs(a-b) > 1 for a, b in zip(actual, expected)):
                errors.append(f'large text area {index}: native bounds differ from CSS by more than 1px')
        if role == 'mini':
            x, frame_width, height = node['position']['x'], node['layoutWidth'], node['layoutHeight']
            intersects = frame_width > 0 and x < right and x+frame_width > left
            frames.append({'index': row['index'], 'x': x-left, 'width': frame_width, 'height': height,
                           'intersects_viewport': intersects})
            if intersects and (frame_width != 60 or height != 132 or x < left-1 or x+frame_width > right+1):
                errors.append(f'mini {row["index"]}: partial or compressed frame ({frame_width}x{height})')
        if role not in ('label', 'miniLabel'):
            continue
        area = areas.get(('area', row.get('area'))) if role == 'label' else areas.get(('miniArea', row['index']))
        if not area or not area.get('visible') or not node['layoutWidth'] or not node['layoutHeight']:
            continue
        dx = node['position']['x'] + node['layoutWidth']/2 - area['position']['x'] - area['layoutWidth']/2
        labels.append({'text': node.get('text'), 'width': node['layoutWidth'], 'center_delta_x': dx})
        if abs(dx) > 1:
            errors.append(f'{node.get("text")}: Label box center differs by {dx:g}px')
        if node.get('text') in ('WIN', 'LOSS', 'NS') and node['layoutWidth'] >= area['layoutWidth']:
            errors.append(f'{node["text"]}: full-width Label; intrinsic text centering is unverified')
    active_large_areas = {row.get('area') for row in rows if row.get('role') == 'label' and row.get('node')
                          and row['node'].get('visible') and row['node']['layoutWidth'] > 0
                          and areas.get(('area', row.get('area')), {}).get('visible')}
    if len(active_large_areas) != 5:
        errors.append('large result/mode/duration/date/score text geometry is incomplete')
    visible_frames = [frame for frame in frames if frame['intersects_viewport']]
    if len(visible_frames) != (width+5)//70:
        errors.append('native mini frame coverage is missing or includes a partial extra frame')
    for frame in visible_frames:
        index = frame['index']
        if abs(frame['x'] - (5+70*index)) > 1:
            errors.append(f'mini {index}: unexpected horizontal position')
        area = areas.get(('miniArea', index))
        active_labels = [row.get('node') for row in rows if row.get('role') == 'miniLabel' and row['index'] == index
                         and row.get('node') and row['node'].get('visible') and row['node']['layoutWidth'] > 0]
        if not area or not area.get('visible') or len(active_labels) != 1:
            errors.append(f'mini {index}: result area/active Label geometry is missing')
        elif (abs(area['position']['x']-left-frame['x']) > 1 or
              abs(area['position']['y']-viewport['position']['y']-24.5) > 1 or
              abs(area['layoutWidth']-60) > 1 or abs(area['layoutHeight']-18.5) > 1):
            errors.append(f'mini {index}: result area bounds differ from design')
    return {'capture': key, 'errors': errors, 'large_text_areas': area_bounds, 'mini_frames': frames, 'label_boxes': labels,
            'limits': 'Panel bounds only. Glyph positions, selected font and rendered pixels are not measured.'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--native-log', type=Path, help='Audit a one-shot native layout log instead of a screenshot')
    parser.add_argument('--screenshot', type=Path)
    parser.add_argument('--crop', help='x,y,width,height of the actual card, including its frame')
    parser.add_argument('--hero', help='Asset filename stem, e.g. warden')
    parser.add_argument('--state', choices=['win', 'loss', 'not_scored'])
    parser.add_argument('--mini', action='store_true')
    parser.add_argument('--brawl', action='store_true')
    parser.add_argument('--mode', default='Street Brawl')
    parser.add_argument('--duration', default='07:43 AVG')
    parser.add_argument('--score', default='2-3')
    parser.add_argument('--date', default='09.10.2026 00:19')
    parser.add_argument('--fonts', type=Path, default=Path('C:/Windows/Fonts'))
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if args.native_log:
        report = audit_native_log(args.native_log)
        args.output.mkdir(parents=True, exist_ok=True)
        (args.output / 'native_report.json').write_text(json.dumps(report, indent=2), encoding='utf8')
        for error in report['errors']:
            print('FAIL:', error)
        print(report['limits'])
        print('Report:', args.output / 'native_report.json')
        raise SystemExit(1 if report['errors'] else 0)
    if not all((args.screenshot, args.crop, args.hero, args.state)):
        parser.error('provide --native-log or --screenshot, --crop, --hero and --state')
    validate_sources()
    data = {'{s:match_mode}': args.mode,
            '{g:citadel_match_time:match_duration}': args.duration,
            '{g:citadel_match_time:streetbrawl_avg_round_time} AVG': args.duration,
            '{d:streetbrawl_score_player_team}-{d:streetbrawl_score_opponent_team}': args.score,
            '{s:game_networth_label}': args.score,
            '{t:s:t:m:match_start_time}': args.date}
    scene = build_scene('mini' if args.mini else 'large', args.hero, args.state, args.brawl, data, args.fonts)
    x, y, width, height = map(int, args.crop.split(','))
    if min(x, y) < 0 or min(width, height) <= 0:
        parser.error('--crop requires nonnegative coordinates and positive dimensions')
    screenshot = Image.open(args.screenshot).convert('RGBA')
    if x+width > screenshot.width or y+height > screenshot.height:
        parser.error('--crop exceeds the screenshot')
    crop = screenshot.crop((x, y, x+width, y+height))
    factor = scene['image'].width / width
    normalized = crop.resize((scene['image'].width, round(height*factor)), Image.Resampling.LANCZOS)
    actual = Image.new('RGBA', scene['image'].size, '#ff00ff')
    actual.paste(normalized, (0, 0))
    metrics, diff = compare(scene, actual)
    metrics.update({'captured_box': [x, y, width, height], 'uniform_scale': factor,
                    'expected_height_at_capture_width': scene['image'].height/factor,
                    'height_error_pixels': height-scene['image'].height/factor,
                    'fields': scene['fields']})
    args.output.mkdir(parents=True, exist_ok=True)
    sheet = Image.new('RGB', (scene['image'].width*2, scene['image'].height+24), '#202020')
    pen = ImageDraw.Draw(sheet)
    pen.text((8, 5), 'ACTUAL CAPTURE (missing rows: magenta)', fill='white')
    pen.text((scene['image'].width+8, 5), 'EXPECTED GEOMETRY / OFFLINE FONTS', fill='white')
    sheet.paste(actual.convert('RGB'), (0, 24))
    sheet.paste(scene['image'].convert('RGB'), (scene['image'].width, 24))
    sheet.save(args.output / 'capture_comparison.png')
    diff.point(lambda value: min(255, value*4)).save(args.output / 'capture_diff_x4.png')
    (args.output / 'capture_report.json').write_text(json.dumps(metrics, indent=2), encoding='utf8')
    print(f'Capture {width}x{height}; expected height at that width: {metrics["expected_height_at_capture_width"]:g}; height error: {metrics["height_error_pixels"]:g}px')
    print(f'Wrote actual/expected comparison and measurements to {args.output}')


if __name__ == '__main__':
    main()
