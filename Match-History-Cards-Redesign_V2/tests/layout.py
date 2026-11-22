"""Check the effective CSS geometry, including the native shared stylesheet."""
from pathlib import Path
import importlib.util
import json
import sys
import tempfile

tool = Path(__file__).resolve().parents[1] / 'tools/verify_layout.py'
assert tool.exists(), 'Offline geometry/pixel tool must exist'
spec = importlib.util.spec_from_file_location('verify_layout', tool)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

native = module.ET.parse(module.ROOT / 'panorama/layout/citadel_match_history_block_large.xml').getroot()[-1]
native.set('class', native.get('class') + ' win GameModeBrawl MCV2HasArt')
computed, _ = module.styles_for(native)
for label in native.iter('Label'):
    if 'MCV2Text' in label.get('class', '').split():
        assert computed[label]['width'] == 'fit-children', 'native nowrap text must center its intrinsic Label, not a full-width box'
        assert computed[label]['horizontal-align'] == 'center'
average = native.find('.//Panel[@id="BrawlAvg"]')
assert computed[average]['flow-children'] == 'none', 'native #BrawlAvg right-flow ignores horizontal centering'
try:
    module.font_for({'font-family': 'radiance', 'font-weight': 'bold'}, 20, Path('C:/Windows/Fonts'))
except AssertionError:
    pass
else:
    raise AssertionError('Unverified lowercase font family must not silently render as Radiance offline')

for state, result, duration, date in [
    ('win', '#15412F', '#63E4A1', '#5E8479'),
    ('loss', '#411516', '#DE3336', '#845E5E'),
    ('not_scored', '#2A2A2A', '#848484', '#848484'),
]:
    for brawl in (False, True):
        scene = module.build_scene('large', 'abrams', state, brawl)
        assert scene['image'].size == (550, 272)
        fields = scene['fields']
        result_box = (86, 26, 148, 28) if state == 'win' else (84, 26, 148, 28)
        score_box = (396, 201, 127, 47)
        for name, box, font_size, color in [
            ('result', result_box, 22, result),
            ('mode', (21, 184, 157, 28), 21, result),
            ('duration', (180, 186, 111, 28), 22, duration),
            ('date', (22, 222, 270, 23), 22, date),
            ('score', score_box, 44, result if brawl else '#163629'),
        ]:
            field = fields[name]
            assert field['box'] == box, (state, brawl, name, field['box'], box)
            assert field['font_size'] == font_size, (name, field)
            assert field['color'] == color, (name, field)
            assert field['weight'] == ('semi-bold' if name == 'score' else 'bold'), (name, field)
        assert fields['score']['text'] == ('2-3' if brawl else '184K')
        assert fields['duration']['text'] == ('07:43 AVG' if brawl else '07:43')
        assert scene['layers'][-1].endswith('count_'+({'win':'win','loss':'loss','not_scored':'ns'}[state])+'_street.png') if brawl else scene['layers'][-1].endswith('count_souls.png')
    mini = module.build_scene('mini', 'solomon', state)
    assert mini['image'].size == (120, 264)
    assert mini['fields']['result']['box'] == (0, 45, 120, 37)
    assert mini['fields']['result']['font_size'] == 38
    assert mini['fields']['result']['color'] == {'win':'#5FD58D', 'loss':'#DE3336', 'not_scored':'#848484'}[state]
    assert mini['fields']['result']['text'] == {'win':'WIN', 'loss':'LOSS', 'not_scored':'NS'}[state]

original = module.STYLESHEET
module.STYLESHEET = original.replace('margin-left: 42.0px;', 'margin-left: 43.0px;')
assert module.build_scene('large', 'abrams', 'not_scored')['fields']['result']['box'][0] == 86
module.STYLESHEET = original

for name, kind, hero, state, brawl in module.CASES:
    scene = module.build_scene(kind, hero, state, brawl)
    reference = module.Image.open(module.ROOT / 'tests/reference' / (name+'.png')).convert('RGBA')
    metrics, _ = module.compare(scene, reference)
    delta = metrics['text_ink']['result']['center_delta_xy']
    if kind == 'mini':
        assert delta and all(abs(value) <= 1 for value in delta), (name, 'mini ink center differs from supplied reference', delta)

module.STYLESHEET = original.replace('overflow: noclip noclip;', 'overflow: squish squish;')
try:
    module.build_scene('large', 'abrams', 'win')
except AssertionError as error:
    assert 'intrinsic line box' in str(error)
else:
    raise AssertionError('Unsafe squish must be rejected instead of producing a reassuring preview')
module.STYLESHEET = original
try:
    module.build_scene('large', 'abrams', 'win', overrides={'{s:match_mode}': 'Overlong mode name ' * 10})
except AssertionError as error:
    assert 'does not emulate native text clipping' in str(error)
else:
    raise AssertionError('clip must never silently reduce the offline font size')
module.validate_sources()
sys.path.insert(0, str(tool.parent))
from compare_capture import audit_native_log
actual_after = audit_native_log(module.ROOT / 'tests/reference/native_layout_after.jsonl')
assert actual_after['errors'] == [], actual_after['errors']
native_log = module.ROOT / 'tests/reference/native_layout_before.jsonl'
observed = audit_native_log(native_log)
assert 'mini 5: partial or compressed frame (55x132)' in observed['errors'], observed
assert 'WIN: full-width Label; intrinsic text centering is unverified' in observed['errors'], observed
assert len(observed['mini_frames']) == 7
records = [json.loads(line.split('[MCV2_NATIVE_LAYOUT] ')[1]) for line in native_log.read_text().splitlines()]
card_x, card_y = 525, 114
template = module.ET.parse(module.ROOT / 'panorama/layout/citadel_match_history_block_large.xml').getroot()[-1]
computed, _ = module.styles_for(template)
for record in records:
    node = record.get('node')
    if record.get('role') == 'mini' and record['index'] == 5:
        node['layoutWidth'] = 60
    if record.get('role') == 'area' and node:
        idx = record['index']
        box = [v/2 for v in module.area_box(computed[template[idx]], (550, 272))]
        node['position']['x'] = int(round(card_x + box[0]))
        node['position']['y'] = int(round(card_y + box[1]))
        node['layoutWidth'] = int(round(box[2]))
        node['layoutHeight'] = int(round(box[3]))
    if record.get('role') == 'label' and node and node.get('text') == 'WIN':
        node['layoutWidth'] = 20
    if record.get('role') == 'miniContainer':
        node['styleGetter'] = {'clip': 'rect(0%, 100.0000%, 100%, 0%)'}
areas = {(r.get('role'), r.get('index')): r['node'] for r in records if r.get('role') in ('area', 'miniArea') and r.get('node')}
for r in records:
    if r.get('role') == 'label' and r.get('node') and r['node'].get('visible'):
        area = areas.get(('area', r.get('area')))
        if area and r['node'].get('layoutWidth'):
            r['node']['position']['x'] = int(round(area['position']['x'] + (area['layoutWidth'] - r['node']['layoutWidth']) / 2))
            r['node']['position']['y'] = area['position']['y']
for index, x in enumerate([1385, 1455, 1525, 1595, 1665, 1735]):
    records.insert(-1, {'capture': records[0]['capture'], 'role': 'miniArea', 'index': index,
                       'node': {'position': {'x': x, 'y': 138}, 'layoutWidth': 60, 'layoutHeight': 19, 'visible': True}})
    records.insert(-1, {'capture': records[0]['capture'], 'role': 'miniLabel', 'index': index,
                       'node': {'position': {'x': x+10, 'y': 138}, 'layoutWidth': 40, 'layoutHeight': 24, 'visible': True, 'text': 'LOSS'}})
with tempfile.TemporaryDirectory() as folder:
    fixture = Path(folder) / 'capture.log'
    fixture.write_text('\n'.join('[MCV2_NATIVE_LAYOUT] '+json.dumps(row) for row in records))
    assert audit_native_log(fixture)['errors'] == [], audit_native_log(fixture)['errors']
    narrow = json.loads(json.dumps(records))
    for row in narrow:
        if row.get('role') == 'miniContainer':
            row['node']['layoutWidth'] = 360
            row['node']['styleGetter']['clip'] = 'rect(0%, 95.8333%, 100%, 0%)'
    fixture.write_text('\n'.join('[MCV2_NATIVE_LAYOUT] '+json.dumps(row) for row in narrow))
    assert audit_native_log(fixture)['errors'] == [], audit_native_log(fixture)['errors']
    no_minis = [row for row in records if not row.get('role', '').startswith('mini') or row.get('role') == 'miniContainer']
    fixture.write_text('\n'.join('[MCV2_NATIVE_LAYOUT] '+json.dumps(row) for row in no_minis))
    assert audit_native_log(fixture)['errors'], 'missing minis must fail coverage instead of passing geometry'
    fixture.write_text('\n'.join('[MCV2_NATIVE_LAYOUT] '+json.dumps(row) for row in records) + '\n[MCV2_NATIVE_LAYOUT] {"capture":9999999999999,"event":"begin"}')
    try:
        audit_native_log(fixture)
    except ValueError:
        pass
    else:
        raise AssertionError('an incomplete fresh capture must not fall back to an older successful capture')
    fixture.write_text('unrelated game output')
    try:
        audit_native_log(fixture)
    except ValueError:
        pass
    else:
        raise AssertionError('an empty/missing native capture must never pass')
base = module.Image.new('RGB', (20, 20), 'white')
sample = base.copy()
pen = module.ImageDraw.Draw(sample)
pen.rectangle((0, 0, 19, 19), outline='black')
pen.rectangle((7, 6, 12, 15), fill='black')
assert module.ink_bbox(sample, base, {'box': (0, 0, 20, 20), 'color': '#000000', 'font_size': 12}) == [7, 6, 13, 16], 'plank edges must not be counted as text ink'
print('PASS: source contracts/offline geometry, fonts/colors, states/modes, 44 hero sets; native rendering not asserted')
