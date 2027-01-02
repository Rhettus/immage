import html,re,sys
import os; D=os.path.join(os.path.dirname(__file__), '..', '')
n=[0]
def ex(label,demo,cls='',dcls=''):
    n[0]+=1; i='snip%d'%n[0]
    code=html.escape(re.sub(r'\n\s*\n','\n',demo.strip()))
    return f'<div class="ds-ex {cls}"><div class="label">{label}</div><div class="demo {dcls}">{demo}</div><div class="code"><button class="btn small copy" data-copy="{i}">Copy</button><pre id="{i}"><code>{code}</code></pre></div></div>'
def comp(id,lvl,name,purpose,meta,demos,do,dont,seen='seen in app'):
    m=''.join(f'<dt>{k}</dt><dd>{v}</dd>' for k,v in meta)
    return f'<article class="ds-comp" id="{id}"><h3>{name}<span class="lvl">{lvl}</span><span class="seen">{seen}</span></h3><p class="purpose">{purpose}</p><dl class="ds-meta">{m}</dl>{"".join(demos)}<div class="ds-dodont"><div class="do"><b>Do</b>{do}</div><div class="dont"><b>Don\'t</b>{dont}</div></div></article>'
IC={'sliders':'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>',
'stack-pairs':'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="12" height="15" rx="1.5"/><path d="M8 2.5h9a2 2 0 0 1 2 2v12M8 8h6m-6 3h6m-6 3h4"/></svg>',
'before-after':'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M12 4.5h6a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5h-6z" fill="currentColor"/></svg>',
'reset':'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 12a8 8 0 1 0 2.3-5.6L4 8"/><path d="M4 4v4h4"/></svg>',
'gear':'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/></svg>',
'crop':'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 2v14a2 2 0 0 0 2 2h14M18 22V8a2 2 0 0 0-2-2H2"/></svg>',
'star':'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 3 1.1-6.2L3 9.7l6.2-.9z"/></svg>',
'ban':'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/></svg>',
'power':'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v8M7 6a7 7 0 1 0 10 0"/></svg>'}
CH='<svg class="chevron open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="m6 15 6-6 6 6"/></svg>'

CH_SHUT=CH.replace("chevron open","chevron")
def panel_head(title, id, opened=True, actions='', group='', cls=''):
    """PanelHead (PanelCard.tsx): a .panel-title row, its label button, the icon buttons, the chevron last."""
    g = f' data-group="{group}"' if group else ''
    return (f'<div class="panel-title foldable{" open" if opened else ""}{" "+cls if cls else ""}">'
            f'<button type="button" class="panel-title-label" data-collapse="{id}"{g} aria-controls="{id}" aria-expanded="{str(opened).lower()}">{title}</button>'
            f'{actions}{CH if opened else CH_SHUT}</div>')
def panel_action(label, icon, attrs='', disabled=False):
    """PanelAction: a 26px icon button on a title row."""
    return f'<button type="button" class="panel-action" aria-label="{label}" title="{label}" {attrs}{" disabled" if disabled else ""}>{icon}</button>'
def group_heading(label, id, opened=True, count=None, cls=''):
    """GroupHeading (GroupHeading.tsx): a folding group inside a card, chevron on the start side."""
    n = f'<span class="count">{count}</span>' if count is not None else ''
    return (f'<h3 class="group-heading{" "+cls if cls else ""}"><button type="button" data-collapse="{id}" aria-controls="{id}" aria-expanded="{str(opened).lower()}">'
            f'{CH if opened else CH_SHUT}<span class="group-heading-label">{label}</span>{n}</button></h3>')
REMOVE_X='<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" width="14" height="14"><path d="M18 6 6 18M6 6l12 12"/></svg>'
def remove_button(label, cls=''):
    """RemoveButton: a row's X, hidden until the row is hovered or focused."""
    return f'<button type="button" class="remove-button{" "+cls if cls else ""}" title="{label}" aria-label="{label}">{REMOVE_X}</button>'
def sl(lbl,mn,mx,v,neu,f='int',step=1,cls='',compact=False,glyph=''):
    return f'<div class="slider{" compact" if compact else ""}"><label title="{lbl}"><span>{lbl}</span>{glyph}</label><input type="range" class="{cls}" min="{mn}" max="{mx}" step="{step}" value="{v}" data-neutral="{neu}" data-format="{f}" aria-label="{lbl}"><button type="button" class="value"></button></div>'

TOOL_ICONS = {
    '⇩': '<path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5"/>',
    '▥': '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14"/>',
    '◇': '<path d="m3 8 9-5 9 5-9 5zm0 5 9 5 9-5M3 17l9 5 9-5"/>',
    '✧': '<path d="m5 19 14-14M8 4v6M5 7h6m5 6v6m-3-3h6"/>',
    '◉': '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4v16"/>',
    '▤': '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 4v16m8-16v16M4 9h4m8 0h4M4 15h4m8 0h4"/>',
    '◩': '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M12 5v14m0 0 8-14"/>',
    '▦': '<path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z"/>',
    '▧': '<path d="M7 8V4h10v4M7 17H4V9h16v8h-3M7 13h10v7H7z"/>',
    '⇧': '<path d="M12 17V4m-4 4 4-4 4 4M4 15v5h16v-5"/>',
    'ⓘ': '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 3 3v2m0 3h.01"/>',
    '⌨': '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M6 10h1m3 0h1m3 0h1m3 0h1M8 14h8"/>',
    '⚐': '<path d="M5 21V4h13l-3 4 3 4H5"/>',
}

def tool(label, glyph, attrs=''):
    mark = IC.get(glyph)
    if mark is None:
        path = TOOL_ICONS.get(glyph)
        mark = (f'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" '
                f'stroke-linejoin="round" aria-hidden="true">{path}</svg>') if path else f'<span aria-hidden="true">{glyph}</span>'

    return f'<button type="button" class="tool" aria-label="{label}" {attrs}>{mark}</button>'

def segments(labels, selected=0, attrs='', variant='small'):
    buttons = ''.join(
        f'<button type="button" class="{"active" if i == selected else ""}" aria-pressed="{str(i == selected).lower()}">{label}</button>'
        for i, label in enumerate(labels)
    )
    return f'<div class="segmented {variant}" role="group" data-single {attrs}>{buttons}</div>'

def accordion(id, title, body, opened=False, actions=''):
    return (
        f'<div class="demo-accordion"><div class="accordion-head"><button class="accordion-title" data-collapse="{id}" '
        f'aria-expanded="{str(opened).lower()}" aria-controls="{id}">{title}<span aria-hidden="true">⌄</span></button>{actions}</div>'
        f'<div class="collapse{" open" if opened else ""}" id="{id}"><div><div class="accordion-body">{body}</div></div></div></div>'
    )

def navigator(id, labels=None, title='Navigator'):
    labels = labels or ['Fit','Fill','1:2','1:1','2:1']
    return (
        f'<div class="navigator"><div class="nav-head"><span>{title}</span>'
        + '<span class="nav-zoomset">'
        + segments(labels, 0, f'aria-label="Navigator zoom" data-navigator="{id}"', 'small nav-zooms wrap inline')
        + '<span class="nav-split"><button class="nav-pick">300%</button><select class="nav-more" aria-label="Zoom percentage"><option></option><option>75%</option><option>150%</option><option>300%</option><option>400%</option></select><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span></span>'
        + f'</div><div class="nav-image" id="{id}"><div class="photo-fake dusk"></div></div></div>'
    )

def outline(body, width=1.8, cls='icon'):
    return (f'<svg class="{cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="{width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{body}</svg>')

FOLDER_ICON = outline('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>')
FOLDER_REFRESH = outline('<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 4v4h4"/>'
                         '<path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 20v-4h-4"/>')
FOLDER_SAMPLE = [('2024', True, [('06', True, [('14', False, [])])])]

def folder_items(nodes, depth=0, parents=()):
    rows = []
    for name, opened, children in nodes:
        selected = (*parents,name) == ('2024','06','14')
        path = '/'.join((*parents,name))
        expanded = f' aria-expanded="{str(opened).lower()}"' if children else ''
        rows.append(f'<li role="treeitem" aria-level="{depth+1}" aria-label="{name}" aria-selected="{str(selected).lower()}"'
                    f' tabindex="{0 if selected else -1}"{expanded}>'
                    f'<div class="folder-row{" active" if selected else ""}" style="padding-inline-start:{8+depth*14}px" title="{path}">'
                    f'<button class="twisty{" open" if opened else ""}{"" if children else " none"}" type="button" tabindex="-1" aria-label="Toggle {name}">'
                    + outline('<path d="m9 5 7 7-7 7"/>',2.6) + '</button>'
                    + FOLDER_ICON + f'<span class="name">{name}</span>'
                    + '<button class="folder-new" type="button" aria-label="Add subfolder" title="Add subfolder">'
                    + outline('<path d="M12 6v12M6 12h12"/>', 2) + '</button>'
                    + '<button class="remove" type="button" tabindex="-1" aria-label="Remove from List" title="Remove from List">×</button></div>'
                    + (f'<ul role="group"{"" if opened else " hidden"}>{folder_items(children,depth+1,(*parents,name))}</ul>' if children else '')
                    + '</li>')
    return ''.join(rows)

def folders(id):
    return (f'<div class="panel folders-panel" data-folder-tree>'
            + panel_head('Folders', id, True, panel_action('Refresh', FOLDER_REFRESH, 'data-folder-refresh'))
            + f'<div class="collapse open" id="{id}"><div><div class="folders-body">'
            '<label class="sub-toggle">Include subfolders <input type="checkbox" class="switch"></label>'
            '<ul class="folders" role="tree" aria-label="Folders">' + folder_items(FOLDER_SAMPLE) + '</ul>'
            '<button type="button" class="folder-add" data-folder-add>+ Add folder…</button>'
            '<p class="folder-status pref-hint" role="status"></p></div></div></div></div>')


def thumb(number, state='', negative=False):
    variant = ' negative' if negative else ''
    label = 'Unconverted orange negative' if negative else f'Sample {number:02d}'
    return (
        f'<button class="thumb {state}{variant}" data-single-item aria-pressed="{str(state == "active").lower()}" aria-label="{label}">'
        f'<span class="thumb-head"><span class="thumb-name">sample-{number:02d}.tif</span><span class="thumb-type">TIF</span></span>'
        f'<span class="thumb-image"><span class="pic{" b" if number % 2 == 0 else ""}"></span></span><span class="thumb-foot"></span></button>'
    )

def histogram():
    return '<div class="histogram"><canvas data-histogram aria-label="Histogram"></canvas><button class="clip clip-low" aria-label="Show shadow clipping" data-toggle aria-pressed="false"></button><button class="clip clip-high" aria-label="Show highlight clipping" data-toggle aria-pressed="true"></button><div class="hist-meta"><span>ISO 100</span><span>24 mm</span><span>f/16</span><span>1/20 s</span></div></div>'

def panel_tools(reset_scope=''):
    modules = outline('<rect x="4" y="4" width="16" height="5" rx="1.5"/><rect x="4" y="11" width="16" height="4" rx="1.5"/>'
                      '<rect x="4" y="17" width="16" height="3" rx="1.5"/><circle cx="7" cy="6.5" r=".6" fill="currentColor"/>')
    fold = outline('<path d="m7 4 5 5 5-5"/><path d="m7 20 5-5 5 5"/>')
    sliders = outline('<path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/>',2)
    reset = outline('<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>')
    actions = [
        ('switch to Advanced mode: darktable’s modules',modules,'data-header-edit aria-pressed="false"'),
        ('collapse all panels (⌥-click a panel to open it alone)',fold,'data-header-fold'),
        ('Adjust mode: pick a slider with a letter, then use the wheel or arrow keys (`)',sliders,'data-toggle aria-pressed="false"'),
        ('reset all: take the image back to its defaults, sliders, crop, look and masks (⌘Z undoes it)',reset,
         f'data-reset-scope="{reset_scope}"' if reset_scope else 'disabled'),
    ]
    return '<div class="head-tools shell-head-tools">' + ''.join(
        f'<button class="tool" type="button" title="{title}" aria-label="{title}" {attrs}>{icon}</button>'
        for title,icon,attrs in actions)+'</div>'

HISTORY_STEPS = (
    ('original', ''), ('input color profile', ''), ('output color profile', ''),
    ('display encoding', ''), ('orientation', ' • auto'),
    ('Tone: Exposure', ''), ('Tone: Contrast', ''), ('Tone: Highlights', ''),
)

def history(id):
    reset = outline('<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/>')
    compress = outline('<path d="M12 22v-6M12 8V2M4 12H2M10 12H8M16 12h-2M22 12h-2M15 19l-3-3-3 3M15 5l-3 3-3-3"/>')
    current_step = len(HISTORY_STEPS) - 1
    rows = ''.join(
        f'<li><button type="button" data-history-step="{step}"'
        + (' class="current" aria-current="step"' if step == current_step else '')
        + (' disabled' if step < 4 else '')
        + f'><span class="num">{step}</span><span class="name">{HISTORY_STEPS[step][0]}'
        + (f'<span class="history-note">{HISTORY_STEPS[step][1]}</span>' if HISTORY_STEPS[step][1] else '')
        + '</span></button></li>'
        for step in range(current_step, -1, -1)
    )
    camera = outline('<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3"/>')
    more = outline('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>')
    # SnapshotList.tsx: above the steps, newest first; the compared row is pressed
    shots = ''.join(
        f'<li class="{"compared" if on else ""}"><button type="button" class="snapshot-main" data-toggle aria-pressed="{str(on).lower()}">'
        f'<span class="name">{name}</span><span class="time">{time}</span></button>'
        f'<button type="button" class="snapshot-more" aria-haspopup="menu" aria-label="Actions for snapshot {name}" title="Restore, Rename, Delete">{more}</button></li>'
        for name, time, on in (('Tone: Highlights', '14:12', False), ('Tone: Exposure', '14:05', True))
    )
    snapshots = ('<div class="snapshots">' + group_heading('Snapshots', id + '-snaps', True, 2)
                 + f'<div id="{id}-snaps" class="collapse open"><div><ul class="snapshot-list">{shots}</ul></div></div></div>')
    return (
        '<div class="panel history" data-history>'
        + panel_head('History', id, True,
            panel_action('Take snapshot', camera)
            + panel_action('Start over', reset, 'data-history-action="reset"')
            + panel_action('Compress history', compress, 'data-history-action="compress"')) +
        f'<div id="{id}" class="collapse open"><div>{snapshots}<ol class="history-list" aria-label="History">{rows}</ol></div></div>'
        '</div>'
    )

def shell():
    toggle = 'data-toggle aria-pressed="false"'
    left = navigator('shell-nav') + accordion('shell-meta','Metadata','ISO 100 · 24 mm · f/16')
    left += accordion('shell-kw','Keywording','<p class="note-plain">Expanded controls inferred.</p>')
    left += folders('shell-folders')
    left += accordion('shell-collections','Collections','Save a filter from Find to see it here.',True)
    left += history('shell-history')
    marks = ''.join(tool(f'{i} stars','star',toggle) for i in range(1,6))
    colors = ''.join(f'<button class="swatch shell-swatch" style="background:var(--label-{color})" aria-label="{color.title()} label" {toggle}></button>' for color in ('red','yellow','green','blue','purple'))
    views = segments(['▥','▦','▣','▤'],1,'aria-label="Library view"')
    groups = [
        [('Import','⇩'),('Library','▥')],
        [('Adjustments','sliders'),('Crop &amp; Geometry','crop'),('Masks','◇'),('Heal and Clone','✧'),('Zone System','◉'),('Film Simulation','▤'),('Film Negative','◩'),('Presets','▦')],
        [('Print','▧'),('Export','⇧')]
    ]
    rail = '<span class="rail-sep"></span>'.join(''.join(tool(label,glyph,'data-toggle aria-pressed="true"' if glyph=='sliders' else toggle) for label,glyph in group) for group in groups)
    rail += '<span class="rail-fill"></span>' + tool('Help','ⓘ',toggle) + tool('Keyboard Shortcuts','⌨',toggle) + tool('Preferences','gear',toggle)
    return (
        '<div class="ds-frame tall shell-wrap"><div class="titlebar"><span class="lights"><i></i><i></i><i></i></span>Immage</div>'
        f'<div class="shell"><div class="left">{left}</div><div class="center">'
        '<div class="viewer shell-viewer"><div class="viewer-file"><strong>sample-01.tif</strong><span>Sample Photos<br>5184 × 2916</span></div>'
        '<div class="shell-photo"><div class="photo-fake dusk"></div></div><span class="status viewer-opening">opening…</span></div>'
        f'<div class="filmstrip" data-thumbs>{thumb(1,"active")}{thumb(2,"selected")}{thumb(3, negative=True)}</div>'
        f'<div class="toolbar"><div class="tool-group"><span>Mark</span>{marks}{colors}'
        + tool('Pick','⚐',toggle) + tool('Reject','ban',toggle)
        + '</div><div class="shell-zoom"><input type="range" min="10" max="200" value="100" data-range-percent aria-label="Viewer zoom"><output>100%</output></div>'
        + views + '<button class="tool" data-drawer="drw1" aria-expanded="false" aria-label="Floating filmstrip">⌃</button></div>'
        f'<div class="strip-slot" id="drw1"><div class="filmstrip">{thumb(4)}</div></div></div>'
        '<div class="right"><div class="panel-head"><h1>Adjustments</h1>' + panel_tools('.right')
        + '</div><div class="shell-tools">' + segments(['Library','Adjustments'],1,'aria-label="Right panel" data-shell-panel')
        + '<div data-shell-edit>' + histogram() + accordion('shell-basic','Basic',sl('Exposure',-5,5,0,0,'ev',0.01)+sl('Highlights',-100,100,-24,0,'signed',glyph='<span aria-hidden="true">⇄</span>'),True)
        + '</div><div data-shell-advanced hidden><a href="#c-advanced">Advanced adjustments</a></div>'
        + '<div data-shell-library hidden>Find · Culling · Preview</div></div>'
        + '<div class="right-foot"><button class="btn" data-demo-message="Settings copied.">Copy…</button><button class="btn" disabled>Paste</button>'
        + '<button class="btn" data-reset-scope=".right">Previous</button><output></output></div></div><div class="rail">'+rail+'</div></div></div>'
    )


PREF_ICONS = [
    '<circle cx="12" cy="12" r="3"/><path d="M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2M6 18l2-2m8-8 2-2"/>',
    '<path d="M4 18a9 9 0 1 1 16 0m-8-5 4-5"/>',
    '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 17 6-6 4 4 2-2 4 4"/><circle cx="15" cy="8" r="1"/>',
    '<path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm13 0v6m-3-3h6"/>',
    '<path d="M7 17.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.46A3.75 3.75 0 0 1 17.25 17.5zM12 10.5v5M9.8 12.7 12 10.5l2.2 2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    '<rect x="4" y="3" width="16" height="7" rx="1.5"/><rect x="4" y="14" width="16" height="7" rx="1.5"/><path d="M8 6h.1m0 11h.1M12 6h5m-5 11h5"/>',
    '<path d="M5 6h5V4a2 2 0 0 1 4 0v2h5v5h-2a2 2 0 0 0 0 4h2v5h-5v-2a2 2 0 0 0-4 0v2H5z"/>',
    '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
]

def pref_row(label, control, hint='', help_text=''):
    help_button = (
        f'<details class="pref-help-disclosure"><summary class="help pref-help" aria-label="About {label}">?</summary>'
        f'<p class="pref-help-tip">{help_text}</p></details>' if help_text else ''
    )
    hint_markup = f'<span class="pref-hint">{hint}</span>' if hint else ''
    return (f'<div class="pref-row"><div class="pref-label"><div class="pref-label-heading">{label}{help_button}</div>'
            f'{hint_markup}</div><div class="pref-control">{control}</div></div>')

def select(label, choices, variant='v-chevron', selected=0):
    control = f'<select class="select {variant}" aria-label="{label}">' + ''.join(
        f'<option{" selected" if i == selected else ""}>{name}</option>' for i, name in enumerate(choices)) + '</select>'
    if variant == 'v-stepper':
        caret = outline('<path d="m5 9 7-5 7 5M5 15l7 5 7-5"/>', 3.2)
        return f'<span class="select-stepper">{control}{caret}</span>'
    return control

def switch(label):
    return f'<input type="checkbox" class="switch" aria-label="{label}">'

def button(label, message):
    return f'<button class="btn small" data-demo-message="{message}">{label}</button>'

def pref_card(title, body):
    return f'<div class="pref-card"><h4>{title}</h4>{body}</div>'

def pref_reveal(label, rows, expanded=False):
    chevron = ('<svg class="pref-reveal-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
               'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
               '<path d="m6 15 6-6 6 6"/></svg>')
    state = ' open' if expanded else ''
    return (f'<details class="pref-reveal"{state}><summary>{label}{chevron}</summary>'
            f'<div class="pref-reveal-body">{rows}</div></details>')

def swatch_choices(label, choices):
    name = label.lower().replace(' ', '-')
    return (f'<div class="pref-swatches" role="group" aria-label="{label}">'
            + ''.join(f'<input type="radio" class="swatch" name="{name}" aria-label="{color}" '
                      f'style="background:{fill}"{" checked" if i == 0 else ""}>'
                      for i,(color,fill) in enumerate(choices)) + '</div>')

PREF_COPY = {
    'prefs.photos.lead': "What a photo starts with the first time it is opened, if it has no edit yet in Immage or darktable. Photos already edited keep their own settings. Keywords follow the photo's first edit instead.",
    'prefs.row.profile.summary': 'Starting look for new RAW photos.',
    'prefs.row.profile.hint': "the color look a raw starts with: one of AgX's own, or darktable's color balance rgb's; JPEGs keep the camera's",
    'prefs.row.lensMethod.summary': 'Where new RAW photos take their lens data from.',
    'prefs.row.lensMethod.hint': 'Lensfun database uses its profile for the lens when it has one; Embedded metadata uses the correction data in the raw file. Photos already edited keep their method',
    'prefs.row.undoBias.summary': 'Even out exposure compensation set on the camera.',
    'prefs.row.undoBias.hint': "Off: a RAW photo shot at -1 EV opens darker and one shot at +1 EV opens brighter, as on the camera. On: Immage reverses that amount. Applies to photos without an edit; photos already edited keep their look",
    'prefs.row.expcomp.summary': 'Added to every new RAW photo.',
    'prefs.row.expcomp.hint': "added to a raw's exposure on a module of its own: Exposure still starts at 0 and adds to it, and Auto allows for it; JPEGs get none",
    'prefs.row.autotone.summary': 'Apply Auto to new RAW photos.',
    'prefs.row.autotone.hint': "Basic's Auto once a raw has rendered: Exposure, AgX's range, Contrast, Highlights, Shadows, Whites and Blacks",
    'immich.lead': 'Immage checks new photos against your Immich library while importing, can export to its albums, and searches it from the Library panel.',
    'morfphoto.lead': 'Use Immage Accelerator to browse, filter, and search a mapped network share.',
    'plugins.lead': 'Send photos to external editors with right-click › Edit In. Returned files appear beside their photo, ready to edit.',
    'immich.card.duplicates': 'Duplicates',
    'immich.card.opening': 'Opening search results',
    'immich.card.server': 'Server',
    'immich.example.opens': 'opens',
    'immich.example.outside': 'downloads (not inside the external library path)',
    'immich.key.forget': 'Forget',
    'immich.key.paste': 'paste the key from Immich',
    'immich.key.replace': 'Replace',
    'immich.key.stored': 'stored',
    'immich.local.notset': '⚠ not set: the importer has no destination folder. Results will download instead of opening.',
    'immich.opening.lead': 'Photos in this external library open from this computer; anything else is downloaded first.',
    'immich.row.certs': 'Self-signed certificate',
    'immich.row.certs.hint': 'accept a server certificate no authority signed',
    'immich.row.connection': 'Connection',
    'immich.row.key': 'API key',
    'immich.row.key.hint': 'kept in {store}; needs {permission}',
    'immich.row.local': 'Folder on this computer',
    'immich.row.local.hint': 'the same photos here: a network share, or a local or external drive',
    'immich.row.matchpath': 'Match the folder path',
    'immich.row.matchpath.hint': 'a photo only counts as in Immich at the path the import gives it',
    'immich.row.path': 'External library path',
    'immich.row.path.hint': 'as listed in Immich under Administration › External Libraries',
    'immich.row.prefix': 'Destination as Immich sees it',
    'immich.row.prefix.expected': 'expected as',
    'immich.row.url': 'Server URL',
    'immich.row.url.hint': 'plain http sends the key unencrypted',
    'immich.row.use': 'Use Immich',
    'immich.row.use.hint': 'enable Immich search, import checks and menu actions',
    'immich.test.failed': 'could not connect: {error}',
    'immich.test.idle': 'check the server and the key',
    'immich.test.key': ', key "{name}"',
    'immich.test.run': 'Test',
    'immich.test.testing': 'Testing…',
    'immich.test.version': 'Immich {version}',
    'morfphoto.enable': 'Enable Immage Accelerator',
    'morfphoto.keyHint': 'The system keychain keeps the key for this server.',
    'morfphoto.localPathHint': 'Pick the mounted network folder that contains the same photos.',
    'morfphoto.mapping': 'Path mapping',
    'morfphoto.paste.apply': 'Apply',
    'morfphoto.paste.button': 'Paste connection',
    'morfphoto.paste.cancel': 'Cancel',
    'morfphoto.paste.hint': 'Paste the code the NAS installer printed. It fills the server URL, key and server folder, then runs Test.',
    'morfphoto.paste.invalid': 'That is not a valid Immage Accelerator connection code. Copy the whole line the installer printed.',
    'morfphoto.paste.label': 'Connection code',
    'morfphoto.paste.placeholder': 'immage-accelerator:?url=...',
    'morfphoto.rescan.button': 'Rescan library now',
    'morfphoto.rescan.hint': 'Ask the saved Immage Accelerator server to fully scan its configured folders and refresh its library index.',
    'morfphoto.rescan.label': 'Rescan library',
    'morfphoto.rescan.title': 'Library index',
    'morfphoto.server': 'Immage Accelerator server',
    'morfphoto.serverPath': 'Folder on the server',
    'morfphoto.serverPathHint': 'The absolute path that Immage Accelerator sees, such as /photos.',
    'morfphoto.syncThumbnails': 'Sync thumbnails for offline browsing',
    'morfphoto.syncThumbnailsHint': 'Download available thumbnails for the mapped catalog in the background. Changes are saved automatically.',
    'morfphoto.testFailed': 'Could not read the Immage Accelerator library. Check the URL, key and server configuration.',
    'morfphoto.testPassed': 'Connected to the Immage Accelerator library.',
    'plugins.add': '+ Add Program',
    'plugins.empty': 'No programs yet. Add one with + Add Program.',
    'plugins.kind.dxo-pureraw.return.lens.hint': 'PureRAW has corrected the lens already',
    'plugins.kind.dxo-pureraw.return.lens.label': 'Turn off lens corrections',
    'plugins.kind.dxo-pureraw.return.noise.hint': 'PureRAW has removed the noise already',
    'plugins.kind.dxo-pureraw.return.noise.label': 'Turn off noise reduction',
    'plugins.kind.dxo-pureraw.return.sharpen.hint': 'if PureRAW’s lens sharpness was on',
    'plugins.kind.dxo-pureraw.return.sharpen.label': 'Turn off sharpening',
    'plugins.kind.helicon-focus.note': 'Choose RAWs, 16-bit TIFFs, or Auto DNG each time you use Edit In.',
    'plugins.kind.photocraft.note': 'Each selected photo opens as an editable layer in a TIFF or PSB beside the first photo.',
    'plugins.look.default': 'Default',
    'plugins.look.enhanced': 'Enhanced',
    'plugins.look.natural': 'Natural',
    'plugins.remove': 'Remove',
    'plugins.row.app': 'Application',
    'plugins.row.look': 'Look',
    'plugins.row.look.hint': 'Macro Studio’s finish on the stack',
    'plugins.row.name': 'Name',
    'plugins.row.name.hint': 'as the Edit In menu shows it',
    'plugins.row.results': 'Results folder',
    'plugins.pureraw.resultsEmpty': 'When empty, Immage looks for results beside each RAW and in its DxO subfolder.',
    'plugins.row.defaultAction': 'Default action',
    'plugins.defaultAction.ask': 'Ask every time',
    'plugins.helicon.mode.raw': 'RAWs',
    'plugins.helicon.mode.tiff': '16-bit TIFFs',
    'plugins.row.strategy': 'Processing strategy',
    'plugins.strategy.stacker': 'Focus Stacker',
    'plugins.macro.strategyHint': 'Set by the Macro Studio preset.',
    'plugins.stacker.defaultRun': 'Edit In › {name} runs {mode} immediately. Hold ⌥ Option to choose instead.',
    'plugins.macro.defaultMigration': 'Default action replaces the old Send setting. Raws was the Send default, so Edit In › Macro Studio still runs immediately.',
    'plugins.stacker.fallbackLabel': 'If the default can’t run',
    'plugins.stacker.fallback': 'The chooser opens and says why. Immage never switches to another option on its own.',
    'plugins.usual': 'the usual place',
    'prefs.choose': 'Choose…',
    'prefs.link.discord': 'Immage on Discord',
    'prefs.link.github': 'Immage on GitHub',
    'prefs.link.home': 'Immage homepage',
}

def copy_text(key, **values):
    return html.escape(PREF_COPY[key].format(**values), quote=True)

def pref_field(label, kind='text', placeholder='', value='', attrs=''):
    return (f'<input class="field" type="{kind}" aria-label="{label}" placeholder="{placeholder}" '
            f'value="{value}" {attrs}>')

def pref_button(label, attrs='', style='small'):
    return f'<button class="btn {style}" type="button" {attrs}>{label}</button>'

def pref_inline(*controls):
    return '<div class="pref-inline">' + ''.join(controls) + '</div>'

def pref_choose(label, placeholder=''):
    return pref_inline(pref_field(label, placeholder=placeholder), pref_button(copy_text('prefs.choose'), 'data-pref-choose'))

def key_row(hint, placeholder=''):
    return pref_row(copy_text('immich.row.key'),
        '<div class="pref-inline" data-pref-key>'
        + pref_field(copy_text('immich.row.key'),'password',placeholder,attrs='autocomplete="new-password" data-pref-secret')
        + '<span class="pill ok" hidden>'+copy_text('immich.key.stored')+'</span>'
        + pref_button(copy_text('immich.key.replace'),'data-key-action="replace" hidden')
        + pref_button(copy_text('immich.key.forget'),'data-key-action="forget" hidden')+'</div>',hint)

def connection_test(service):
    idle = copy_text('immich.test.idle') if service == 'immich' else ''
    good = (copy_text('immich.test.version',version='2.0') + copy_text('immich.test.key',name='demo')
            if service == 'immich' else copy_text('morfphoto.testPassed'))
    warn = (copy_text('immich.test.failed',error='demo server unavailable')
            if service == 'immich' else copy_text('morfphoto.testFailed'))
    test = pref_button(copy_text('immich.test.run'),
        f'data-pref-test data-pending="{copy_text("immich.test.testing")}" data-good="{good}" data-warn="{warn}" disabled',
        'small' if service == 'immich' else '')
    return pref_row(copy_text('immich.row.connection'),test,f'<span data-test-hint role="status">{idle}</span>')

def server_url():
    label = copy_text('immich.row.url')
    return pref_row(label,pref_field(label,'url',attrs='data-pref-url'),
        '<span class="warn" data-http-hint hidden>'+copy_text('immich.row.url.hint')+'</span>')

def immich_prefs():
    server = pref_card(copy_text('immich.card.server'),
        pref_row(copy_text('immich.row.use'),switch(copy_text('immich.row.use')),copy_text('immich.row.use.hint'))
        + server_url() + key_row(copy_text('immich.row.key.hint',store='the macOS Keychain',permission='asset.read'),
                               copy_text('immich.key.paste'))
        + pref_row(copy_text('immich.row.certs'),switch(copy_text('immich.row.certs')),copy_text('immich.row.certs.hint'))
        + connection_test('immich'))
    prefix = copy_text('immich.row.prefix')
    match = '<input class="switch" type="checkbox" data-pref-reveal="immich-match" aria-label="'+copy_text('immich.row.matchpath')+'">'
    duplicates = pref_card(copy_text('immich.card.duplicates'),
        pref_row(copy_text('immich.row.matchpath'),match,copy_text('immich.row.matchpath.hint'))
        + '<div id="immich-match" hidden>'+pref_row(prefix,pref_field(prefix),copy_text('immich.row.prefix.expected')+' <code>photos/2024</code>')+'</div>')
    external, local = copy_text('immich.row.path'), copy_text('immich.row.local')
    opening = pref_card(copy_text('immich.card.opening'),
        '<p class="pref-hint">'+copy_text('immich.opening.lead')+'</p>'
        +pref_row(external,pref_field(external),copy_text('immich.row.path.hint'))
        +pref_row(local,pref_choose(local),copy_text('immich.row.local.hint')
          +'<br><span class="warn">'+copy_text('immich.local.notset')+'</span>')
        +'<p class="pref-hint"><span class="good">✓ sample.tif</span> '+copy_text('immich.example.opens')
        +' <code>photos/sample.tif</code><br><span class="warn">✗ sample.tif</span> '+copy_text('immich.example.outside')+'</p>')
    return '<div data-pref-service="immich">'+server+duplicates+opening+'<p class="prefs-status" role="status"></p></div>'

def accelerator_prefs():
    code = copy_text('morfphoto.paste.label')
    paste = ('<div data-paste-panel>'+pref_button(copy_text('morfphoto.paste.button'),'data-paste-code="open"')
        +'<div class="pref-inline" data-code-fields hidden>'+pref_field(code,placeholder=copy_text('morfphoto.paste.placeholder'),attrs='data-pasted-value')
        +pref_button(copy_text('morfphoto.paste.apply'),'data-paste-code="apply"')
        +pref_button(copy_text('morfphoto.paste.cancel'),'data-paste-code="cancel"')+'</div>'
        +'<p role="alert" class="pref-hint warn" hidden>'+copy_text('morfphoto.paste.invalid')+'</p></div>')
    enable = copy_text('morfphoto.enable')
    server = pref_card(copy_text('morfphoto.server'),
        pref_row(enable,f'<input type="checkbox" class="switch" data-pref-reveal="accel-index" aria-label="{enable}">')
        +pref_row(copy_text('morfphoto.syncThumbnails'),switch(copy_text('morfphoto.syncThumbnails')),copy_text('morfphoto.syncThumbnailsHint'))
        +server_url()+pref_row(code,paste,copy_text('morfphoto.paste.hint'))+key_row(copy_text('morfphoto.keyHint')))
    remote, local = copy_text('morfphoto.serverPath'),copy_text('immich.row.local')
    paths = pref_card(copy_text('morfphoto.mapping'),
        pref_row(remote,pref_field(remote,attrs='data-pref-root'),copy_text('morfphoto.serverPathHint'))
        +pref_row(local,pref_choose(local),copy_text('morfphoto.localPathHint'))+connection_test('accelerator'))
    index = pref_card(copy_text('morfphoto.rescan.title'),pref_row(copy_text('morfphoto.rescan.label'),
        pref_button(copy_text('morfphoto.rescan.button'),'data-pref-rescan',''),copy_text('morfphoto.rescan.hint')))
    return ('<div data-pref-service="accelerator">'+server+paths+'<div id="accel-index" hidden>'+index
        + pref_card('Local catalog','<p class="pref-hint">Catalog metrics are unavailable in this example.</p>')
        + pref_card('NAS activity','<p class="pref-hint">Server activity is unavailable in this example.</p>')+'</div>'
        '<p class="prefs-status" role="status"></p><p class="pref-hint">Immage Accelerator grew out of morfPhoto.</p></div>')

def plugin_prefs():
    kinds = [
        ('dxo-pureraw','DxO PureRAW'),('macro-studio','Macro Studio'),
        ('helicon-focus','Helicon Focus'),('photocraft','PhotoCraft')
    ]
    cards = []
    name = copy_text('plugins.row.name')
    app = copy_text('plugins.row.app')
    for kind,label in kinds:
        body = ''
        if (kind,label) in kinds[:2]:
            body += pref_row(name,pref_field(name,value=label,attrs='data-plugin-name'),copy_text('plugins.row.name.hint'))
        application = f'<span class="pref-value">{label}{" 4" if kind == "dxo-pureraw" else ""}</span>'
        app_path = {'macro-studio': '/Applications/Macro Studio.app',
                    'dxo-pureraw': '/Applications/DxO PureRAW 4.app'}.get(kind, '')
        body += pref_row(app,pref_inline(application,pref_button(copy_text('prefs.choose'),'data-pref-choose')),app_path)
        if kind == 'dxo-pureraw':
            results = copy_text('plugins.row.results')
            body += pref_row(copy_text('plugins.row.strategy'), '<span class="pref-value">RAW Preprocessor</span>',
                             'Set by the DxO PureRAW preset.')
            raw_copy = 'Offer Process a RAW Copy'
            body += pref_row(raw_copy, switch(raw_copy).replace('class="switch"', 'class="switch" checked'),
                             'duplicates the RAW first, so the returned DNG has its own name')
            body += pref_row(results, pref_choose(results, 'Usual place'),
                             copy_text('plugins.pureraw.resultsEmpty'))
            for setting in ('lens','noise','sharpen'):
                key = f'plugins.kind.dxo-pureraw.return.{setting}'
                return_label = copy_text(key+'.label')
                control = switch(return_label)
                if setting != 'sharpen':
                    control = control.replace('class="switch"', 'class="switch" checked')
                body += pref_row(return_label, control, copy_text(key+'.hint'))
            actions = [copy_text('plugins.defaultAction.ask'), 'Process Original RAW', 'Process a RAW Copy']
            action = segments(actions, selected=1, attrs=f'aria-label="Default action for {label}"', variant='stacker-segments')
            hint = (copy_text('plugins.stacker.defaultRun', name=label, mode=actions[1])
                    + ' Default is Process Original RAW, so Edit In › DxO PureRAW still runs immediately, as it does today.')
            body += pref_row(copy_text('plugins.row.defaultAction'), action, hint)
        if kind == 'macro-studio':
            strategy = f'<span class="pref-value">{copy_text("plugins.strategy.stacker")}</span>'
            body += pref_row(copy_text('plugins.row.strategy'), strategy, copy_text('plugins.macro.strategyHint'))
            look_label = copy_text('plugins.row.look')
            looks = [copy_text('plugins.look.'+item) for item in ('natural', 'enhanced', 'default')]
            look = segments(looks, attrs=f'aria-label="{look_label}"', variant='stacker-segments')
            body += pref_row(look_label, look, copy_text('plugins.row.look.hint'))
            actions = [copy_text(key) for key in ('plugins.defaultAction.ask', 'plugins.helicon.mode.raw', 'plugins.helicon.mode.tiff')]
            action = segments(actions, selected=1, attrs=f'aria-label="Default action for {label}"', variant='stacker-segments')
            hint = copy_text('plugins.stacker.defaultRun', name=label, mode=actions[1]) + ' ' + copy_text('plugins.macro.defaultMigration')
            body += pref_row(copy_text('plugins.row.defaultAction'), action, hint)
        if kind in ('dxo-pureraw', 'macro-studio'):
            fallback = f'<span class="stacker-fallback">{copy_text("plugins.stacker.fallback")}</span>'
            body += pref_row(copy_text('plugins.stacker.fallbackLabel'), fallback)
            body += pref_row('', pref_button(copy_text('plugins.remove'), 'disabled', 'small danger'))
        cards.append(f'<div data-plugin-card="{kind}" hidden>'+pref_card(label,body)+'</div>')
    return ('<div data-plugins>'
        '<p class="prefs-lead">Choose a discovered application to apply its preset or pick a strategy for a custom program. '
        '<a href="prototypes/edit-in-settings.html">Try the Add Program prototype</a>.</p>'
        + ''.join(card.replace(' hidden>', '>', 1) for card in cards) +
        '<p class="prefs-status" role="status"></p></div>')

PREF_REVEAL_COPY = {
 'prefs.card.memory': 'Memory',
 'prefs.row.memory': 'Memory',
 'prefs.profile.reset': "return Advanced's preview settings to {profile}'s",
 'prefs.customized': '(customized)',
 'prefs.row.memory.summary.default': 'About ½ of system memory.',
 'prefs.row.memory.hint': "how much memory Immage's caches use in total: the render caches, the views of the photo already shown and the library's thumbnails. {level}. the render part applies once Immage starts again; views and thumbnails follow at once",
 'prefs.row.memory.hint.default': "Default uses about half of this computer's memory",
 'prefs.memory.small': 'Small',
 'prefs.default': 'Default',
 'prefs.memory.large': 'Large',
 'prefs.row.workers': 'Library workers',
 'prefs.row.workers.hint': 'how many library thumbnails, metadata tasks and photo transfers run at the same time. These limits are separate, so this is not a shared total. Transfers keep each photo and its sidecars together. More workers can help on fast disks or network drives; fewer may be quicker when the drive is busy. Changes apply to subsequent import batches and new move or copy jobs',
 'prefs.row.workers.summary': 'Thumbnail, metadata and photo transfer workers. 2 by default.',

 'prefs.card.gpu': 'GPU',
 'prefs.row.aiupscale': 'AI upscaling',
 'prefs.row.aiupscale.hint.some': 'the GPU AI upscaling at export runs on',
 'prefs.gpu.auto': 'Automatic ({name})',
 'prefs.row.gpuedit': 'Edit on the GPU',
 'prefs.row.gpuedit.summary': 'Use the graphics card for edits.',
 'prefs.row.gpuedit.hint': 'renders the photo on the graphics card while you edit, as exports and the whole-photo render behind the viewer already are; off keeps edits on the CPU. without a usable GPU darktable uses the CPU either way. smaller drafts for slow sliders still apply, though on the GPU frames are seldom slow enough',
 'modules.shown': '{shown} of {total} shown',
 'prefs.advanced': 'Advanced',
 'prefs.card.previews': 'Previews',
 'prefs.reset': 'Reset',
 'prefs.off': 'Off',
 'prefs.choose': 'Choose…',
 'prefs.profile.quality': 'Quality',
 'prefs.profile.balanced': 'Balanced',
 'prefs.profile.performance': 'Performance',
 'prefs.profile.balanced.summary': '75% drag previews.',
 'prefs.profile.balanced.hint': 'for decent modern computers: drag previews at 75%, without grain, '
                                "texture and diffuse or sharpen's sharpening, and in full on release",
 'prefs.row.profile.perf': 'Performance profile',
 'prefs.row.dragsize': 'Preview size while dragging',
 'prefs.row.dragsize.summary': 'Preview resolution during edits; full on release.',
 'prefs.row.dragsize.hint': 'while a slider, wheel or curve moves, the photo renders at this share of '
                            'its full size, and in full on release. 100% turns off smaller drafts for '
                            'slow sliders',
 'prefs.row.drafts': 'Smaller drafts for slow sliders',
 'prefs.row.drafts.summary': 'Reduce preview size when edits are slow.',
 'prefs.row.drafts.hint': "while a slider early in darktable's pipe moves (Exposure, White Balance, "
                          'noise reduction), the photo renders smaller again, so each frame comes '
                          'sooner. off keeps the preview size',
 'prefs.row.drafttime': 'Draft time',
 'prefs.row.drafttime.summary': 'Time before reducing preview resolution.',
 'prefs.row.drafttime.hint': 'how long darktable may take on a frame while a slider moves before the '
                             'next one is smaller; less is quicker and softer. applies when smaller '
                             'drafts are on',
 'prefs.row.loupe': 'Detail loupe',
 'prefs.row.loupe.summary': 'Show a 100% detail preview in Adjustments.',
 'prefs.row.loupe.hint': 'show a 100% preview in Adjustments; use its picker to inspect a point on the '
                         'photo',
 'prefs.row.shared': 'Shared-memory frames',
 'prefs.row.shared.summary': 'Share viewer frames without copying.',
 'prefs.row.shared.hint': 'hands each frame to the window in memory both share, rather than copying it '
                          'through Tauri. off to compare the two in the GUI benchmark',
 'prefs.row.screenscale': "Drag drafts at the screen's scale",
 'prefs.row.screenscale.summary': 'Match drag previews to the display scale.',
 'prefs.row.screenscale.hint': "while a slider moves, renders the photo for this screen's {screen}%, "
                               'not the {window}% the window is drawn at and shrunk from: fewer pixels '
                               'for darktable. the frame after letting go is full size either way. off '
                               'to compare the two in the GUI benchmark',
 'prefs.row.fitscale': "Fit frames at the screen's scale",
 'prefs.row.fitscale.summary': 'Match Fit previews to the display scale; off for sharper detail.',
 'prefs.row.fitscale.hint': "renders the settled Fit frame for this screen's scale and lets the page "
                            'enlarge it. turn it off if the photo looks soft. takes effect on the next '
                            'frame',
 'prefs.row.readahead': 'Read ahead',
 'prefs.row.readahead.summary': 'Decode nearby RAW photos in advance.',
 'prefs.row.readahead.hint': 'photos whose raws are decoded while you edit, in the direction you last '
                             'stepped, so the arrow keys open them without the decode (some 300 ms for '
                             'a compressed raw). each holds its raw in memory, about 50 MB for 24 '
                             'megapixels',
 'prefs.row.readaheadboth': 'Read ahead both ways',
 'prefs.row.readaheadboth.summary': 'Also decode photos behind the current one.',
 'prefs.row.readaheadboth.hint': 'as many photos behind the open one too, for stepping back',
 'modules.lead': 'Choose which darktable module each tool uses; it determines the sliders shown. '
                 'Existing edits keep their modules, and new choices apply when Preferences closes. '
                 'Global and Masks have separate choices.',
 'modules.title': 'Modules',
 'modules.row.summary.default': 'Immage defaults',
 'modules.row.hint.default': 'Immage’s default modules, including exposure for Blacks and contrast & '
                             'texture for Clarity and Texture',
 'modules.mode.default': 'Default',
 'modules.mode.custom': 'Custom',
 'modules.global': 'Global',
 'modules.masks': 'Masks',
 'modules.maskcard': 'Mask adjustments',
 'modules.advanced': 'Advanced modules',
 'modules.advanced.lead': 'In Advanced mode, hidden modules leave Add module, the module search and '
                          'the tone mapper switch. A photo that uses a hidden module still shows its '
                          'card, marked hidden, so every edit stays reachable.',
 'modules.lut.card': '3D LUT folder',
 'modules.lut.row': 'LUT folder',
 'modules.lut.summary': 'Where the LUT 3D module finds its files.',
 'modules.lut.hint': "the LUT 3D card's file button opens here and refuses files outside it; a photo "
                     "keeps the file's path relative to this folder. Empty uses your home folder, as "
                     'darktable does',
 'modules.lut.home': 'Home folder',
 'modules.filter': 'Filter modules',
 'modules.essentials': 'Essentials only',
 'modules.showall': 'Show all',
 'modules.hideall': 'Hide all',
 'fields.maskModule.whiteBalance': 'White Balance',
 'fields.maskModule.exposureBlacks': 'Exposure and Blacks',
 'fields.maskModule.whitesHueSaturation': 'Whites, Hue and Saturation',
 'fields.maskModule.hsl': 'HSL',
 'fields.maskModule.colorGrading': 'Color Grading',
 'fields.maskModule.dehaze': 'Dehaze',
 'fields.maskModule.noise': 'Noise',
 'fields.darktable.colorCalibration': 'color calibration',
 'fields.darktable.exposure': 'exposure',
 'fields.darktable.colorBalanceRgb': 'color balance rgb',
 'fields.darktable.colorEqualizer': 'color equalizer',
 'fields.darktable.hazeRemoval': 'haze removal',
 'fields.darktable.denoiseProfiled': 'denoise (profiled)'}

def pref_reveal_text(key):
    return html.escape(PREF_REVEAL_COPY[key], quote=True)

def performance_prefs(include_gpu=False):
    t = pref_reveal_text

    def choices(name, labels, selected=0):
        return segments(labels, selected, f'aria-label="{t(f"prefs.row.{name}")}"')

    def setting(name, control):
        key = f'prefs.row.{name}'
        return pref_row(t(key), control, t(f'{key}.summary'), t(f'{key}.hint'))

    profiles = choices('profile.perf', [t(f'prefs.profile.{label}') for label in ('quality', 'balanced', 'performance')], 1)
    reset_title = t('prefs.profile.reset')
    reset = (f'<button class="btn small" type="button" data-reset-segments="{reset_title}" '
             f'title="{reset_title.format(profile=t("prefs.profile.balanced"))}" disabled>{t("prefs.reset")}</button>')
    profile = pref_row(t('prefs.row.profile.perf'), profiles + reset, t('prefs.profile.balanced.summary'),
                       t('prefs.profile.balanced.hint'))
    rows = (
        setting('dragsize', choices('dragsize', ['50%', '75%', '100%'], 1))
        + setting('drafts', choices('drafts', [t('prefs.off'), '70%', '50%']))
        + setting('drafttime', choices('drafttime', ['40 ms', '60 ms', '80 ms', '120 ms'], 1))
        + setting('loupe', switch(t('prefs.row.loupe')))
        + setting('shared', switch(t('prefs.row.shared')))
        + setting('readahead', choices('readahead', [t('prefs.off'), '1', '2', '3'], 1))
        + setting('readaheadboth', switch(t('prefs.row.readaheadboth')))
    )
    advanced = f'<span>{t("prefs.advanced")}<span data-preview-customized hidden> {t("prefs.customized")}</span></span>'
    previews = f'<div data-performance-preview>{pref_card(t("prefs.card.previews"), profile + pref_reveal(advanced, rows))}</div>'
    if not include_gpu:
        return previews
    gpu = t('prefs.row.gpuedit')
    upscale = t('prefs.row.aiupscale')
    provider = 'Apple CoreML'
    gpu_rows = (
        pref_row(gpu, f'<input class="switch" type="checkbox" checked aria-label="{gpu}">',
                 'Using Apple graphics.', t('prefs.row.gpuedit.hint'))
        + pref_row(upscale, select(upscale, [t('prefs.gpu.auto').format(name=provider), provider], 'v-stepper'),
                   t('prefs.row.aiupscale.hint.some'))
    )
    memory = pref_card(t('prefs.card.memory'),
        pref_row(t('prefs.row.memory'),
             segments([t('prefs.memory.small'), t('prefs.default'), t('prefs.memory.large')], 1, 'aria-label="Memory"'),
             t('prefs.row.memory.summary.default') + ' About 2 GB for views, 4 GB for thumbnails.',
             t('prefs.row.memory.hint').format(level=t('prefs.row.memory.hint.default')))
        + setting('workers', choices('workers', ['1', '2', '3', '4', '6', '8'], 1)))
    return pref_card(t('prefs.card.gpu'), gpu_rows) + previews + memory

def module_prefs():
    t = pref_reveal_text

    def module_value(label, value):
        return pref_row(label, f'<span class="pref-value" title="{value}">{value}</span>')

    modes = segments([t('modules.mode.default'), t('modules.mode.custom')], attrs='aria-label="Modules"')
    settings = pref_card(t('modules.title'), pref_row(t('modules.title'), modes,
        t('modules.row.summary.default'), t('modules.row.hint.default')))
    global_rows = [
        ('Profile', 'AgX, color balance rgb'),
        ('Black &amp; White', 'color calibration'),
        ('White Balance', 'color calibration'),
        ('Tone', 'exposure, AgX, color balance rgb'),
        ('Presence', 'contrast &amp; texture'),
    ]
    global_settings = pref_card('Basic', ''.join(module_value(label, value) for label, value in global_rows))
    masks = [
        ('whiteBalance', 'colorCalibration'),
        ('exposureBlacks', 'exposure'),
        ('whitesHueSaturation', 'colorBalanceRgb'),
        ('hsl', 'colorEqualizer'),
        ('colorGrading', 'colorBalanceRgb'),
        ('dehaze', 'hazeRemoval'),
        ('noise', 'denoiseProfiled'),
    ]
    selected_masks = [
        ('Contrast', 'color balance rgb'),
        ('Highlights and Shadows', 'tone equalizer'),
        ('Texture', 'contrast &amp; texture'),
        ('Clarity', 'contrast &amp; texture'),
        ('Saturation', 'color balance rgb'),
    ]
    mask_rows = ''.join(module_value(label, value) for label, value in selected_masks)
    mask_rows += ''.join(module_value(t(f'fields.maskModule.{label}'), t(f'fields.darktable.{value}'))
                         for label, value in masks)
    mask_settings = pref_card(t('modules.maskcard'), mask_rows)
    lut = (f'<div class="pref-module-tools lut-folder"><input class="field" value="{t("modules.lut.home")}" '
           f'aria-label="{t("modules.lut.card")}"><button class="btn" type="button" '
           f'data-demo-message="Select a folder.">{t("prefs.choose")}</button><output></output></div>')
    filter_tools = (f'<div class="pref-module-tools"><input class="field" type="search" '
                    f'placeholder="{t("modules.filter")}" aria-label="{t("modules.filter")}">'
                    f'<button type="button" class="btn small">{t("modules.essentials")}</button></div>')
    visibility = (
        f'<button type="button" class="btn small">{t("modules.showall")}</button>'
        f'<button type="button" class="btn small">{t("modules.hideall")}</button>'
    )
    advanced = (f'<p class="prefs-lead">{t("modules.advanced.lead")}</p>'
                + pref_card(t('modules.lut.card'), pref_row(t('modules.lut.row'), lut,
                            t('modules.lut.summary'), t('modules.lut.hint')))
                + filter_tools
                + pref_card('Basic', pref_row(t('modules.title'), visibility,
                                            t('modules.shown').format(shown=1, total=1))
                            + pref_row('Exposure', switch('Exposure'))))
    return (settings + pref_reveal(t('modules.global'), global_settings, expanded=True)
            + pref_reveal(t('modules.masks'), mask_settings)
            + pref_reveal(t('modules.advanced'), advanced))

def new_photos_prefs():
    profiles = (
        ('AgX', ('AgX Default', 'Unmodified Primaries', 'Blender', 'Blender Punchy',
                 'Sigmoid-like', 'Sigmoid-like Smooth', 'Smooth')),
        ('Color Balance RGB', ('Standard', 'Natural Skin', 'Vibrant Colors', 'Legacy')),
    )
    def options(labels):
        return ''.join(f'<option>{label}</option>' for label in labels)

    def photo_select(label, choices):
        caret = outline('<path d="m7 10 5 5 5-5"/>', 2.4)
        return (f'<span class="prefs-photo-select"><select class="select" aria-label="{label}">'
                f'{choices}</select>{caret}</span>')

    profile_options = ''.join(f'<optgroup label="{group}">{options(labels)}</optgroup>'
                              for group, labels in profiles)
    exposure = ('<input type="checkbox" class="switch" data-new-photo-exposure '
                'aria-label="Starting exposure" aria-controls="new-photo-exposure-amount">')
    amount = ('<input id="new-photo-exposure-amount" class="field prefs-photo-amount" type="number" '
              'aria-label="Amount" min="-3" max="3" step="0.1" value="1" disabled>')
    return (
        pref_card('Profile', pref_row('Profile', photo_select('Profile', profile_options),
                                      copy_text('prefs.row.profile.summary'), copy_text('prefs.row.profile.hint'))
                  + pref_row('Lens correction method', photo_select('Lens correction method',
                             options(('Lensfun database', 'Embedded metadata'))),
                             copy_text('prefs.row.lensMethod.summary'), copy_text('prefs.row.lensMethod.hint')))
        + pref_card('Exposure', pref_row('Undo camera exposure bias', switch('Undo camera exposure bias'),
                                         copy_text('prefs.row.undoBias.summary'), copy_text('prefs.row.undoBias.hint'))
                    + pref_row('Starting exposure', exposure,
                                         copy_text('prefs.row.expcomp.summary'), copy_text('prefs.row.expcomp.hint'))
                    + pref_row('Amount', amount, 'in EV, from -3 to +3'))
        + pref_card('Auto Tone', pref_row('Apply Auto', switch('Apply Auto'),
                                          copy_text('prefs.row.autotone.summary'), copy_text('prefs.row.autotone.hint')))
    )

def about_prefs():
    return (
        pref_card('Immage', '<div class="prefs-legal">'
                  '<p>Immage 0.49.1 (commit ff277a0ebf), Copyright © 2026 the Immage authors</p>'
                  '<p>Its raw processing engine is darktable 5.7.0+2302, Copyright © 2009–2026 darktable developers.</p>'
                  '<p>Immage is free software: you can redistribute it and/or modify it under the terms of the GNU General '
                  'Public License as published by the Free Software Foundation, either version 3 of the License, '
                  'or (at your option) any later version.</p>'
                  '<p>Immage is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even '
                  'the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General '
                  'Public License for more details.</p></div>')
        + pref_card('Maps', '<div class="prefs-legal">'
                    '<p>Map data © OpenStreetMap contributors, available under the Open Database License (ODbL). '
                    'Map tiles provided by the OpenStreetMap Foundation.</p>'
                    '<p>Interactive maps use Leaflet, Copyright © 2010–2023 Volodymyr Agafonkin '
                    'and © 2010–2011 CloudMade, under the BSD 2-Clause license.</p>'
                    '<button type="button" class="btn" data-demo-message="Immage opens the OpenStreetMap copyright page.">'
                    'OpenStreetMap attribution</button> '
                    '<button type="button" class="btn" data-demo-message="Immage opens the Leaflet license.">'
                    'Leaflet license</button><output></output></div>')
    )

def ai_model_pref_card():
    return ('<section class="pack-example" data-pack="lama">'
        '<div class="pack-h"><div class="pack-t"><h5>Generative removal (LaMa)</h5>'
        '<span class="pack-chip">Non-commercial</span><span class="pack-chip">208 MB</span></div>'
        '<span class="pack-st" role="status">' + outline('<path d="M4 12.5 9.5 18 20 6.5"/>')
        + '<span class="pack-st-text">Installed · verified</span></span></div>'
        '<dl class="pack-dl"><dt>What it does</dt><dd>Fills a selected object or brushed area with surrounding content.</dd></dl>'
        '<div class="pack-acts"><span class="pack-acts-grow"></span><button type="button" class="btn small">Remove</button></div></section>')


def preferences():
    theme_icons = [
        ('Import theme', '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/>'
                         '<path d="M14 2v5a1 1 0 0 0 1 1h5M12 18v-6m-3 3 3 3 3-3"/>',
                         'data-demo-message="Select a theme file."'),
        ('Export theme', '<path d="M12 2v13m4-9-4-4-4 4M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/>',
                         'data-demo-message="Theme export preview."'),
        ('Remove theme', '<path d="M10 11v6m4-6v6M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
                         'disabled'),
    ]
    tools = ''.join(f'<button class="tool" type="button" title="{label}" aria-label="{label}" {attrs}>'
                    f'{outline(path)}</button>' for label, path, attrs in theme_icons)
    theme_actions = (
        '<div class="theme-prefs"><div class="pref-swatches" data-pref-swatches role="radiogroup" aria-label="Theme"></div>'
        '<div class="theme-prefs-bar"><span data-pref-theme-name></span><div class="theme-prefs-actions">'
        + tools + '<output></output></div></div></div>'
    )
    editing = pref_card('Editing', pref_row(
        'Editing mode', segments(['Simple','Advanced'], attrs='aria-label="Editing mode"'),
        'Simple sliders, or darktable’s modules.', 'Simple shows Immage\'s sliders. Advanced shows the same groups with darktable\'s own modules. The photo and its edits do not change'))
    workspace = pref_card('Workspace', pref_row(
        'Theme', theme_actions, 'interface colors; applies immediately')
        + pref_row('Language', select('Language',['System default','English','Deutsch','Français','Español'],'v-stepper'),
                   'interface language; takes effect when Immage next starts. Relaunch saves the current photo first')
        + pref_row('Canvas', swatch_choices('Canvas',[('Dark','#121212'),('Gray','#767676'),('White','#fff')]),
                   'Background behind the photo. L cycles colors.', 'behind the photo, full screen too; neutral gray judges tones without a dark surround, white as on a print. L steps through them')
        + pref_row('Overlay color', swatch_choices('Overlay color',
                   [('Yellow','#fadc14'),('Red','#e62828'),('Custom',
                    'radial-gradient(circle,#33ccff 0 53%,transparent 57%),'
                    'conic-gradient(#f33,#fd3,#3d5,#3cf,#36f,#c3f,#f33)')]),
                   'Mask overlay and heal brush.', 'a mask\'s overlay on the photo, and the heal brush\'s stroke as it is painted'))
    tabs = [
        ('General', '', editing + workspace + '<h3>AI models</h3>' + ai_model_pref_card()),
        ('Performance', '', performance_prefs(include_gpu=True)),
        ('New Photos', copy_text('prefs.photos.lead'), new_photos_prefs()),
        ('Modules', pref_reveal_text('modules.lead'), module_prefs()),
        ('Immich', copy_text('immich.lead'), immich_prefs()),
        ('Immage Accelerator', copy_text('morfphoto.lead'), accelerator_prefs()),
        ('Plugins', copy_text('plugins.lead'), plugin_prefs()),
        ('About', '', about_prefs()),
    ]
    nav = []
    panels = []
    for i, (title, intro, body) in enumerate(tabs):
        graphic = f'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">{PREF_ICONS[i]}</svg>'
        name = 'Immage <br>Accelerator' if title == 'Immage Accelerator' else title
        nav.append(f'<button role="tab" id="pt{i}" aria-selected="{str(i==0).lower()}" aria-controls="pp{i}">{graphic}<span>{name}</span></button>')
        lead = f'<p class="prefs-lead">{intro}</p>' if intro else ''
        panels.append(f'<div id="pp{i}" role="tabpanel" aria-labelledby="pt{i}"{" hidden" if i else ""}>{lead}{body}</div>')
    footer_icons = [
        ('prefs.link.home', '<circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.900-3.500 8.500c-2.500-2.600-3.500-5.400-3.500-8.500s1-5.900 3.500-8.500z" />'),
        ('prefs.link.discord', '<path d="M7 6.500c3-1.300 7-1.300 10 0 1.800 2.700 2.600 5.400 2.500 8.500-1.200.9-2.400 1.400-3.700 1.800l-.9-1.500M7 6.500C5.200 9.200 4.400 11.900 4.500 15c1.200.9 2.400 1.400 3.700 1.800l.9-1.500" /><circle cx="9.500" cy="12" r=".9" /><circle cx="14.500" cy="12" r=".9" />'),
        ('prefs.link.github', '<path d="M9 19c-4 1.200-4-2-6-2.500m12 4.500v-3.100a2.700 2.700 0 0 0-.8-2.100c2.600-.3 5.300-1.300 5.300-5.700a4.400 4.400 0 0 0-1.200-3.100 4.100 4.100 0 0 0-.1-3.100s-1-.3-3.200 1.200a11 11 0 0 0-5.800 0C7.100 3.800 6.100 4.100 6.100 4.100a4.100 4.100 0 0 0-.1 3.100A4.400 4.400 0 0 0 4.800 10.300c0 4.400 2.700 5.400 5.300 5.700a2.700 2.700 0 0 0-.8 2.100V21" />'),
    ]
    links = ''.join(f'<button type="button" aria-label="{copy_text(key)}" title="{copy_text(key)}" '
                    f'data-pref-footer="{copy_text(key)}">{outline(path,1.7)}</button>' for key,path in footer_icons)
    return (
        '<div class="prefs-frame"><div class="modal prefs" role="dialog" aria-labelledby="prefs-title"><nav class="prefs-tabs">'
        '<h2 id="prefs-title">Preferences</h2><div role="tablist" aria-orientation="vertical">'
        + ''.join(nav) + '</div><div class="prefs-about"><span>Immage 0.49.1</span><span>commit ff277a0ebf</span>'
        + '<span>darktable 5.7.0+2302</span><div class="prefs-links">'+links+'</div></div></nav>'
        + '<div class="prefs-pane"><div class="prefs-scroll">'+''.join(panels)+'</div>'
        + '<div class="prefs-foot"><span class="prefs-note">changes apply as you make them</span>'
        + '<button class="btn primary" data-demo-message="Preferences applied.">Done</button><output role="status"></output></div></div></div></div>'
    )

TOUR_STEPS = [
    ('Welcome','Get to know the tools you use to organize and edit photos.','viewer',''),
    ('Import','Add a folder to start working with your photos.','left',''),
    ('Library','Browse your folders, find photos, and mark your picks.','left',''),
    ('Edit','Pick a photo in the filmstrip or grid, then edit with the tools in the rail.','rail','Adjustments · Crop &amp; Geometry'),
    ('Advanced modules','Choose Advanced in Preferences to use the darktable module stack.','right',''),
    ('Send photos out','Export a photo or send it to an external editor.','rail','Export · Edit In'),
    ('Preferences','Set up Immage for the way you work.','rail',''),
]

def tour():
    steps = ''.join(f'<div data-tour-step="{target}"{" hidden" if i else ""}><div class="tour-count">{i+1} of 7</div>'
                    f'<h3>{title}</h3><p>{body}</p><span class="tour-callout"{" hidden" if not callout else ""}>{callout} ⤵</span></div>'
                    for i, (title,body,target,callout) in enumerate(TOUR_STEPS))
    return (
        '<div class="tour-demo" data-tour><div class="tour-scene" aria-hidden="true">'
        '<div class="tour-target" data-spot="left">Folders<br>Collections</div><div class="tour-target" data-spot="viewer"><div class="photo-fake dusk"></div></div>'
        '<div class="tour-target" data-spot="right">Library<br>Find<br>Culling</div><div class="tour-target" data-spot="rail">▥<br>◇<br>⇧<br>⚙</div></div>'
        '<div class="tour-layer" data-tour-layer data-spotlight="viewer"><div class="tour-spotlight"></div><div class="tour-card">'
        + steps + '<label class="row check"><input type="checkbox">Don’t show on startup</label><div class="tour-foot">'
        + '<span class="tour-dots" aria-hidden="true"><span class="on"></span>'+ '<span></span>'*6 + '</span>'
        + '<button class="btn small" data-tour-action="skip">Skip</button><button class="btn small" data-tour-action="back" disabled>Back</button>'
        + '<button class="btn small primary" data-tour-action="next">Next</button></div></div></div>'
        + '<button class="btn small tour-restart" data-tour-action="restart" hidden>Restart tour</button></div>'
    )

TOK=['window','panel','card','inset','hover','text','text-2','text-3','track','thumb','accent','border','on-accent','focus','error','success','graph-bg','graph-grid']
sw=''.join(f'<div class="ds-sw"><div class="chip" style="background:var(--{t})"></div><div class="t" data-token="{t}"><b>--{t}</b><span></span></div></div>' for t in TOK)
fixed=[('x-danger','#ff6b6b','danger, reject'),('x-warn','#f5b041','warn'),('x-note','#d1ad62','note'),('x-good','#7fd18b','good'),('label-red','#e5484d','label'),('label-yellow','#f5c518','label'),('label-green','#46a758','label'),('label-blue','#3e7bfa','label'),('label-purple','#9b5de5','label')]
sw2=''.join(f'<div class="ds-sw"><div class="chip" style="background:{h}"></div><div class="t"><b>--{t}</b><span>{h}</span><em>{u} · hard-coded</em></div></div>' for t,h,u in fixed)
CT=[('var(--text)','var(--panel)',4.5,'Body text on panel'),('var(--text-2)','var(--card)',4.5,'Labels on card'),('var(--text-3)','var(--card)',4.5,'Pref hint on card'),('var(--text-3)','var(--inset)',4.5,'Hint on inset'),('var(--on-accent)','var(--accent)',4.5,'Primary button'),('var(--track)','var(--card)',3,'Slider track (non-text)'),('var(--focus)','var(--inset)',3,'Field focus border'),('var(--error)','var(--inset)',4.5,'Danger button (--error)'),('var(--warn)','var(--card)',4.5,'Warn hint (--warn)'),('var(--success)','var(--card)',4.5,'Success hint (--success)')]
ct=''.join(f'<tr data-contrast="{a}|{b}|{r}"><td><span class="sample" style="padding:2px 8px;border-radius:4px">Aa</span></td><td>{d}</td><td><code>{a}</code> on <code>{b}</code></td><td class="num ratio"></td><td class="num">{r}:1</td><td class="res"></td></tr>' for a,b,r,d in CT)
C=[]
C.append(comp('c-button','Atom','Button','Text actions in dialogs, panel footers and Preferences.',[('Anatomy','Label; optional inline icon or spinner.'),('Variants','default <code>.btn</code>, <code>.primary</code>, <code>.danger</code>, <code>.small</code>, <code>.small.on</code>, <code>.icon-label</code>'),('States','default, hover (<code>--hover</code>), focus (UA default ring today), disabled (opacity .45), loading'),('Copy','Verb first, Title Case ("Use Unique Name"); ellipsis only when another step follows ("Copy…").'),('A11y','7px×14px padding ≈ 32px tall. No explicit focus style (cleanup #3). Icon-label buttons keep the icon decorative and the visible label as the accessible name.'),('Source','styles.css:1066-1077, 1350, 2511')],
 [ex('Variants and states','<button class="btn">Cancel</button><button class="btn primary">Done</button><button class="btn danger">Reset</button><button class="btn small">Auto</button><button class="btn small on" data-toggle aria-pressed="true">On</button><button class="btn" disabled>Paste</button><button class="btn primary" aria-busy="true"><span class="spin-inline"></span>Saving…</button>',dcls='on-panel'),
  ex('Icon and label', '<button class="btn small icon-label"><span class="icon-label-icon" aria-hidden="true">'+outline('<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M10 9.5l6.5 2.6-2.8 1.1-1.1 2.8z" fill="currentColor"/>')+'</span><span class="icon-label-text">AI object</span></button><button class="btn small icon-label"><span class="icon-label-icon" aria-hidden="true">'+outline('<path d="M18.4 3.6a2 2 0 0 1 2.8 2.8L12 15.6 8.4 12z"/><path d="M8.4 12c-2.3 0-3.9 1.6-3.9 3.9 0 1.6-.7 2.7-2 3.6 4.4.6 8.2-.4 9.5-3.9z"/>')+'</span><span class="icon-label-text">Brush</span></button>',dcls='on-panel')],
 'One primary per footer, last on the right, after Cancel.','Two primaries, or a destructive action as the primary.'))
C.append(comp('c-tool','Atom','Icon button (tool)','Icon-only actions in toolbars, panel heads and the right-hand rail.',[('Variants','<code>.tool</code> 28px, rail 34px, toolbar 24px wide, <code>.on</code>, <code>.reject.on</code>'),('States','hover, on, disabled (<code>--text-3</code>), focus (UA)'),('A11y','Needs <code>aria-label</code> paired with a <code>title</code> tooltip (the mouse over); toggles use <code>aria-pressed</code>. A disabled button keeps its <code>title</code>, which carries the reason. 24px toolbar width meets 2.5.8 minimum.'),('Source','styles.css:805-844, 1238-1240; icons.tsx')],
 [ex('Toolbar group (stars, reject, toggle)',f'<div class="tool-group"><button class="tool" aria-label="1 star" data-toggle aria-pressed="false">{IC["star"]}</button><button class="tool" aria-label="2 stars" data-toggle aria-pressed="false">{IC["star"]}</button><span class="sep"></span><button class="tool reject" aria-label="Reject" data-toggle aria-pressed="false">{IC["ban"]}</button><button class="tool" aria-label="Adjustments" disabled>{IC["sliders"]}</button></div><div class="rail" style="flex-direction:row;padding:6px"><button class="tool on" aria-label="Adjustments" aria-pressed="true">{IC["sliders"]}</button><button class="tool" aria-label="Crop &amp; Geometry">{IC["crop"]}</button><button class="tool" aria-label="Preferences">{IC["gear"]}</button></div><div class="toolbar" style="display:flex"><div class="tool-group view-tools"><button class="tool view on" aria-label="Stack RAW+JPEG pairs" title="Unstack RAW+JPEG pairs" data-toggle aria-pressed="true">{IC["stack-pairs"]}</button><span class="sep"></span><button class="tool view" aria-label="Before / after">{IC["before-after"]}</button></div></div>',dcls='on-panel')],
 'Give every icon button an accessible name and a tooltip.','Rely on color alone for on/off; pair with aria-pressed.'))
C.append(comp('c-field','Atom','Text field and select','Typed input in dialogs, Preferences, Find and metadata. With several photos selected, Metadata writes a field to all of them and shows a Mixed placeholder when values differ.',[('Variants','dialog field (6px 9px, r7) plus 5 drifting recipes; native select with CSS caret'),('States','default, focus (border <code>--focus</code>), disabled (.4), error (proposed <code>aria-invalid</code>)'),('A11y','Field fill vs card ≈1.14:1, so the boundary is hard to see (1.4.11).'),('Source','styles.css:1043-1056, 892, 920, 2595, 2010, 2933, 2942')],
 [ex('Field, select, error, disabled','<input class="field" placeholder="file name, such as IMG_0001" aria-label="Search"><select class="select" aria-label="Language"><option>System default</option><option>English</option></select><input class="field" aria-label="Name" aria-invalid="true" value="bad/name"><input class="field" aria-label="Disabled" disabled value="disabled">',dcls='on-card'),
  ex('Metadata field with differing values (Mixed)','<div class="meta-text-control"><input class="field" aria-label="Caption" placeholder="Mixed"></div>',dcls='on-card'),
  ex('The six text-field recipes in use (cleanup #4)','<input class="field" value="dialog 6/9 r7" aria-label="a"><input class="field v-meta" value="meta 4/7 r6" aria-label="b"><input class="field v-kw" value="keyword 5/8 r6" aria-label="c"><input class="field v-preset" value="preset 7/10 r9" aria-label="d"><input class="field v-tile" value="tile 1/4 r4" aria-label="e"><input class="field v-print" value="12" aria-label="f">',dcls='on-card')],
 'Use the dialog recipe everywhere; label every field.','Use a placeholder as the only label.'))
C.append(comp('c-slider','Atom → Molecule','Slider and labeled slider row','The core editing control: label, value readout, 3px track, 13px ring thumb (filled, with 0 marked on the track, when Preferences\' Filled sliders is on).',[('Behavior','Drag; wheel moves a notch; double-click label/track or press Backspace/Delete to reset to neutral; double-click readout or press Enter on slider/readout to type (Enter commits, Esc cancels).'),('States','default, at-neutral (readout <code>--text-3</code>), disabled, editing, gradient tracks (Temp, Tint)'),('A11y','Arrow keys adjust value; Backspace/Delete resets; Enter opens typed entry on both slider and readout.'),('Copy','Labels from darktable/Lightroom ("Exposure"); EV shown as +0.00.'),('Source','Controls.tsx:210-290; styles.css:445-531, 1941')],
 [ex('Basic panel rows (drag, wheel, double-click)','<div style="width:100%;max-width:320px">'+sl('Temp',2000,12000,3940,5000,'kelvin',10,'temp')+sl('Tint',-150,150,32,0,'signed',1,'tint',glyph='<span aria-hidden="true">⇄</span>')+sl('Exposure',-5,5,0,0,'ev',0.01,'',True)+sl('Contrast',-100,100,0,0,'signed',1,'',True)+sl('Highlights',-100,100,-24,0,'signed',1,'',True)+'<div class="slider compact disabled"><label>Whites</label><input type="range" min="-100" max="100" value="0" data-neutral="0" disabled aria-label="Whites"><button type="button" class="value"></button></div></div>',dcls='on-card')],
 'Keep neutral obvious (dimmed readout) and resettable.','Hide the numeric value; photographers read it.'))
C.append(comp('c-switch','Atom','Switch, checkbox, radio','Binary settings (switch in Preferences), confirmations (native checkbox), single choice (Find radios).',[('States','off, on, disabled (.4), focus (UA)'),('A11y','Switch is a native checkbox, so Space toggles. Off track 1.21:1 vs card (cleanup #8). Radios: roving tabindex, arrows.'),('Copy','Checkbox labels are sentences: "Don’t show this confirmation again".'),('Source','PrefsUI.tsx PrefSwitch; styles.css:543-569, 1039, 2290-2299; FindEditors.tsx:360')],
 [ex('Switch, checkbox row, radio group','<input type="checkbox" class="switch" aria-label="Include subfolders"><input type="checkbox" class="switch" checked aria-label="On"><input type="checkbox" class="switch" disabled aria-label="Disabled"><label class="row check"><input type="checkbox"> Don’t show this confirmation again</label><div class="fe-radios" role="radiogroup" aria-label="Rejected" style="width:220px"><button role="radio" aria-checked="true" data-value="hide"><span class="fe-dot"></span><span class="name">Hide rejected</span><span class="count">12</span></button><button role="radio" aria-checked="false"><span class="fe-dot"></span><span class="name">Show rejected</span></button><button role="radio" aria-checked="false"><span class="fe-dot"></span><span class="name">Only rejected</span><span class="count">3</span></button></div>',dcls='on-card')],
 'Use a switch for settings that apply immediately.','Use a switch inside a dialog that needs Done/Cancel.'))
C.append(comp('c-segmented','Atom','Segmented control','Mutually exclusive modes and panel tabs in a recessed, bordered tray with a raised active pill: Treatment, Heal, Navigator zoom, curve channels and file tabs.',[('Variants','default, <code>small</code>, <code>wrap</code>, <code>inline</code>, <code>blocked</code> option, <code>channels</code> (R/G/B fills), <code>role="tablist"</code> (panel, channel and file tabs), localized options stay content-sized and wrap onto another row before label text splits'),('A11y','<code>SegmentedControl.tsx</code> uses <code>role="radiogroup"</code>/<code>role="radio"</code> with roving <code>tabIndex</code> and RTL-aware arrow keys by default; <code>role="tablist"</code>/<code>role="tab"</code> for panel tabs and <code>role="group"</code>/<code>aria-pressed</code> for action strips. Advanced module tabs use content-sized buttons so long labels wrap.'),('Source','SegmentedControl.tsx; Controls.tsx; HealPanel.tsx; ParametricEditor.tsx; CullGroups.tsx; Navigator.tsx; styles.css (.segmented)')],
 [ex('Click to switch','<div class="segmented small" role="radiogroup" aria-label="Editing mode" data-single style="width:150px"><button role="radio" aria-checked="true" class="active">Simple</button><button role="radio" aria-checked="false">Advanced</button></div><div class="segmented channels" role="radiogroup" aria-label="Channel" data-single style="width:220px"><button role="radio" aria-checked="true" class="active">RGB</button><button role="radio" aria-checked="false" class="ch-r">R</button><button role="radio" aria-checked="false" class="ch-g">G</button><button role="radio" aria-checked="false" class="ch-b">B</button></div><div class="segmented choice" role="radiogroup" aria-label="Treatment" data-single><button role="radio" aria-checked="true" class="active">Color</button><button role="radio" aria-checked="false">B&amp;W</button></div>',dcls='on-card'),
 ex('Localized labels fit','<div class="segmented heal-mode" style="width:240px" role="radiogroup" aria-label="Heal" data-single><button role="radio" aria-checked="true" class="active">Heilen</button><button role="radio" aria-checked="false">Klonen</button><button role="radio" aria-checked="false">Füllen</button><button role="radio" aria-checked="false">Weichzeichnen</button></div><div class="segmented small cg-sort" style="width:110px" role="group" aria-label="Sortierung" data-single><button aria-pressed="true" class="active">Qualität</button><button aria-pressed="false">Zeit</button></div>',dcls='on-card'),
 ex('Long module tabs wrap','<div class="segmented small module-card-tabs" style="width:240px" role="tablist" aria-label="Color calibration"><button role="tab" aria-selected="true" class="active">CAT</button><button role="tab" aria-selected="false">R</button><button role="tab" aria-selected="false">G</button><button role="tab" aria-selected="false">B</button><button role="tab" aria-selected="false">Colorfulness</button><button role="tab" aria-selected="false">Brightness</button><button role="tab" aria-selected="false">Gray</button></div>',dcls='on-card')],
 'Use <code>SegmentedControl</code> with <code>radiogroup</code> for modes, <code>tablist</code> for panel tabs, and <code>group</code> for action strips.','Use segmented controls for one-off commands.'))
C.append(comp('c-swatch','Atom','Color swatch, tag, badge, kbd','Labels, theme picker, file-type badges and shortcut keys.',[('A11y','Toolbar swatches 15px with 3px margins (spacing exception). Name each color (aria-label).'),('Source','styles.css:847-872, 366, 3154, 631, 1556; library.ts:68')],
 [ex('Swatches and small labels','<span style="display:flex"><button class="swatch" style="background:#e5484d" aria-label="Red" data-toggle aria-pressed="false"></button><button class="swatch" style="background:#f5c518" aria-label="Yellow" data-toggle aria-pressed="true"></button><button class="swatch" style="background:#46a758" aria-label="Green" data-toggle aria-pressed="false"></button><button class="swatch" style="background:#3e7bfa" aria-label="Blue" data-toggle aria-pressed="false"></button><button class="swatch" style="background:#9b5de5" aria-label="Purple" data-toggle aria-pressed="false"></button></span><div class="pref-swatches" role="radiogroup" aria-label="Theme"><button class="swatch" role="radio" aria-checked="true" style="background:#0e0e0e" aria-label="Dark"></button><button class="swatch" role="radio" aria-checked="false" style="background:#171819" aria-label="Graphite"></button><button class="swatch" role="radio" aria-checked="false" style="background:#e5e5e5" aria-label="Light"></button></div><span class="thumb-type">ARW</span><span class="thumb-type edited"><span class="thumb-edited" title="edited"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"><path d="M2.5 7.5h9M19 7.5h2.5M2.5 16.5h2.5M12.5 16.5h9"/><circle cx="15.5" cy="7.5" r="3.2" fill="currentColor"/><circle cx="8.5" cy="16.5" r="3.2" fill="currentColor"/></svg></span>ARW</span><span class="tag">2 edits</span><span class="module-card-tag">1</span><kbd>⌘Z</kbd>',dcls='on-card')],
 'Give each swatch a name and a visible selected ring.','Rely on hue alone to tell labels apart.'))
C.append(comp('c-help','Atom','Help button and tooltip','The "?" next to a Preferences label opens an explanation.',[('Behavior','Shows on hover, focus and click; Esc hides.'),('A11y','16px visible circle with a 24px hit area via <code>::after</code> at <code>inset: -5px</code> around its 14px padding box (WCAG 2.5.8). Four tooltip mechanisms exist.'),('Source','PrefsUI.tsx PrefHelp; styles.css:3441-3444')],
 [ex('Hover or Tab to it','<span class="pref-label-heading">Canvas <button class="pref-help" aria-label="Help for Canvas" aria-describedby-tip="tip1">?</button><span class="pref-help-tip" id="tip1" role="tooltip" hidden style="top:24px;left:0">Background behind the photo. L cycles colors.</span></span>',dcls='on-card')],
 'Keep the tip text short and also reachable by keyboard.','Put required information only in a tooltip.'))
C.append(comp('c-feedback','Atom','Spinner, progress, status, notes','Working indicators, progress bars, status pills and warnings. Finished job notices fade automatically and can offer a follow-up action.',[('Copy','Status messages are lowercase "area: message" ("presets: {error}"); errors say what happened and that nothing changed.'),('Source','styles.css:232-248, 1059, 220, 2144-2165, 334, 1714')],
 [ex('Loading, progress, status, notes','<span class="working"><span class="spinner"></span></span><span class="spinner lg"></span><div class="progress" style="width:160px"><div class="bar" style="width:62%"></div></div><div class="progress indeterminate" style="width:160px"><div class="bar"></div></div><span class="status">5184 px × 2916 px (300 ppi)</span><div class="activity"><span>PhotoCraft: rendering</span><div class="bar"><div style="width:40%"></div></div></div><div class="activity"><span class="failed">PhotoCraft: nothing was saved</span></div><span class="note">raws only</span><span class="note-plain warn">changes apply next start</span>',dcls='on-panel')],
 'Say what is happening and offer an action when one exists.','Leave a spinner with no text for long jobs.'))
def presence_panel():
    def subcard(title, label):
        return (f'<div class="subcard"><div class="subcard-head">{title}</div>'
                + sl(label,-100,100,0,0,'signed')+'</div>')
    return (
        '<div class="panel adjust presence-example">' + panel_head('Basic','presence-basic') +
        '<div id="presence-basic" class="collapse open"><div><div class="panel-body"><section>'
        + group_heading('Presence','presence-section') +
        '<div id="presence-section" class="collapse open"><div><div class="section-body">'
        + subcard('Texture','Medium details') + subcard('Clarity','Medium details')
        + '</div></div></div></section></div></div></div></div>'
    )

def collections_panel():
    def row(name, checked=False, hover=False):
        return ('<li' + (' class="hover"' if hover else '') + '><button type="button" class="saved-filter-name" aria-pressed="' + str(checked).lower() + '">'
                '<span class="saved-filter-check" aria-hidden="true">' + ('✓' if checked else '') + '</span><span class="saved-filter-label">' + name + '</span></button>'
                + remove_button('Delete ' + name, 'saved-filter-delete') + '</li>')
    menu = ('<div class="context-menu saved-filter-menu" role="menu" style="inset-block-start:70px;inset-inline-start:60px">'
            '<button type="button" role="menuitem">Rename</button><button type="button" role="menuitem">Update from current Find</button>'
            '<div class="menu-sep"></div><button type="button" role="menuitem" disabled>Move up</button><button type="button" role="menuitem">Move down</button>'
            '<div class="menu-sep"></div><button type="button" role="menuitem">Delete</button></div>')
    return ('<div class="panel saved-filters-panel" style="position:relative;max-width:276px;min-height:250px">'
            + panel_head('Collections','collections-demo')
            + '<div id="collections-demo" class="collapse open"><div><div class="saved-filter-body"><ul class="saved-filter-rows">'
            + row('Five stars, 2025', True) + row('Unedited portraits', False, True) + '</ul></div></div></div>' + menu + '</div>')

C.append(comp('c-panel','Molecule','Panel head, panel card, group heading, row remove, collapse','The expand/collapse structure of every side panel: a title row (label button, icon buttons, chevron last), groups that fold under a start-side chevron, and rows whose X shows on hover.',[('Behavior','Click a title row to toggle; ⌥-click opens one alone; body eases 0.22s. Row X buttons show on hover or focus; Collections rows also open a right-click menu.'),('A11y','The title is a button with aria-expanded; icon buttons sit beside it and do not fold the card.'),('Source','PanelCard.tsx (PanelHead, PanelAction), GroupHeading.tsx, RemoveButton.tsx, SavedFiltersPanel.tsx; styles.css "PanelHead:", "GroupHeading:", "RemoveButton:"')],
 [ex('Basic · Presence · Texture and Clarity',presence_panel(),'stack'),
  ex('Collections: hovered row shows its X, right-click menu open',collections_panel(),'stack')],
 'Fold Basic and Presence independently. Use button, aria-expanded and aria-controls as a keyboard recommendation.',
 'Texture in Presence is seen in capture 13. Clarity and mask Color Grading are inferred. Section.group is unused. Subcard heads are captions without fold actions.'))
C.append(comp('c-editing-presets','Organism','Editing Presets panel','Choose an editing recipe, a built-in Immage preset, or a darktable module preset in Edit or the Library.',
 [('Layout','The title row carries New preset… (+) and Manage presets… as icon buttons, then the chevron. The search field is always shown. Groups fold under a group heading with a count; rows look like Collections rows, with an aperture or tag mark when a preset carries a Lens name or metadata. Below the list: contents, a label and value grid, Amount (dimmed until applied) and, in the Library grid or for a preset with a Lens name or metadata, a full-width apply button.'),
  ('Behavior','In Edit a click on a row applies it to the open photo. In the Library grid a click selects the row and Apply to N photos applies it. A preset with a Lens name or metadata opens the review instead, from Review and apply… in the grid. The review shows the photo count, saved metadata opt-in, and separate Lens fill/replace controls before applying.'),
  ('Source','EditingPresets.tsx, PanelCard.tsx, GroupHeading.tsx; styles.css')],
 [ex('Compact preset list and selection summary',
  '<div class="panel editing-presets-demo">'
  + panel_head('Editing Presets','epd-body',True,
      panel_action('New preset…', outline('<path d="M12 6v12M6 12h12"/>',2))
      + panel_action('Manage presets…', outline('<circle cx="12" cy="12" r="3"/><path d="M4 12h5M15 12h5M4 6h9M17 6h3M4 18h3M11 18h9"/>',1.8)))
  + '<div id="epd-body" class="collapse open"><div><div class="editing-presets-body">'
  '<input class="field editing-presets-search" type="search" aria-label="Search presets" placeholder="Search presets">'
  '<div class="editing-presets-group">' + group_heading('User presets','epd-user',True,2) +
  '<div class="collapse open" id="epd-user"><div>'
  '<button class="editing-preset-row" aria-pressed="true"><span class="name">M.Zuiko 17mm recipe</span><span class="editing-preset-mark" title="Lens name">'
  + outline('<circle cx="12" cy="12" r="9"/><path d="m12 3 3.5 6M20 9h-7M18.5 17.5 15 11.5M12 21l-3.5-6M4 15h7M5.5 6.5 9 12.5"/>',1.6) +
  '</span></button><button class="editing-preset-row" aria-pressed="false"><span class="name">Wedding warm</span><span class="editing-preset-mark" title="Metadata">'
  + outline('<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1"/>',1.6) + '</span></button></div></div></div>'
  '<div class="editing-presets-group">' + group_heading('Built-in Immage presets','epd-immage',True,1) +
  '<div class="collapse open" id="epd-immage"><div><button class="editing-preset-row" aria-pressed="false"><span class="name">Vivid</span></button></div></div></div>'
  '<div class="editing-presets-group">' + group_heading('Built-in darktable presets','epd-darktable',False,142) +
  '<div class="collapse" id="epd-darktable"><div><button class="editing-preset-row" aria-pressed="false"><span class="name">Neutral</span></button></div></div></div>'
  '<div class="editing-presets-selection"><p>Exposure · Lens metadata</p>'
  '<dl class="meta-grid"><dt class="k">Lens</dt><dd>Olympus M.Zuiko 17mm f/1.8</dd><dt class="k">Metadata</dt><dd>Rating, labels</dd></dl>'
  '<div class="editing-presets-amount off"><span class="label">Amount</span><span class="value">100%</span><input type="range" min="0" max="100" value="100" disabled aria-label="Amount"></div>'
  '<button class="btn primary editing-presets-apply">Review and apply…</button>'
  '<p class="editing-presets-target">3 photos selected</p></div></div></div></div></div>',dcls='on-panel'),
  ex('Batch review with optional Lens metadata',
  '<div class="modal-backdrop" style="position:relative;min-height:250px;padding:12px;background:var(--window)"><div class="modal epd-review" role="dialog" aria-modal="true" aria-labelledby="epd-review-title"><div class="modal-head"><h2 id="epd-review-title">Apply M.Zuiko 17mm recipe</h2></div><div class="modal-body"><p>3 photos selected</p><p class="note-plain">Exposure · Rating · Labels · Lens metadata</p><label class="row check"><input type="checkbox"> Apply saved metadata</label><label class="row check"><input type="checkbox"> Apply saved lens name</label><label class="row check"><input type="checkbox" disabled> Replace existing lens names</label><p class="note-plain">Fill missing lens names, including No Lens.</p></div><div class="modal-foot"><button class="btn">Cancel</button><button class="btn primary">Apply preset</button></div></div></div>',dcls='on-panel')],
  'Keep each preset name on one line and show its contents only after selection.','Put preset contents in a second line on every row or mix the Looks rail into this list.',seen='source (production)'))
MODULE_COPY = {
    'dialogs.moduleOrder.title': 'Module order',
    'fields.addModule.alreadyOn': "already on this photo; the card's ... menu adds another instance",
    'fields.addModule.button': 'Add a module to {group}',
    'fields.addModule.buttonLabel': 'Add module',
    'fields.addModule.darktableModules': 'darktable modules',
    'fields.advanced.noModules': 'No darktable modules yet',
    'fields.advanced.notApplicable': 'darktable cannot apply this module to this photo',
    'fields.advanced.openPhoto': 'Open a photo to add modules',
    'fields.advanced.search': 'Search modules',
    'fields.family.moduleFor': 'Module for {label}',
    'fields.family.switch': 'Switch {label}',
    'fields.instance.cannotDeleteFirst': "the first instance, which Simple's sliders show, can be switched off but not deleted",
    'fields.instance.delete': 'Delete',
    'fields.instance.duplicate': 'Duplicate',
    'fields.instance.first': "already the first of this module's instances",
    'fields.instance.instances': 'Instances',
    'fields.instance.instancesOf': 'Instances of {name}',
    'fields.instance.last': "already the last of this module's instances",
    'fields.instance.moveDown': 'Move down in the pipe',
    'fields.instance.moveUp': 'Move up in the pipe',
    'fields.instance.new': 'New instance',
    'fields.instance.rename': 'Rename…',
    'fields.module.hidden': 'hidden',
    'fields.module.hiddenHint': 'Hidden in Preferences > Modules; this photo uses it, so its card stays',
    'fields.module.onOff': '{name} on or off',
    'fields.module.reset': 'Reset {name}',
    'fields.module.resetHint': "Reset to darktable's defaults",
    'fields.module.simple': 'Simple',
    'fields.module.simpleHint': "Simple's sliders also edit this module",
    'fields.preset.duplicate': 'A preset with this name already exists for this module.',
    'fields.preset.for': 'Presets for {name}',
    'fields.preset.import': 'Import darktable preset…',
    'fields.preset.saveNew': 'Save new preset…',
    'fields.preset.title': 'Module presets',
}

def module_text(key, **values):
    return html.escape(MODULE_COPY[key].format(**values))

MODULE_ICONS = {
    'order': '<path d="M7 4v16M4 7l3-3 3 3M4 17l3 3 3-3"/><path d="M14 8h7M14 12h7M14 16h7"/>',
    'add': '<path d="M5 12h14M12 5v14"/>',
    'presets': '<path d="M15 12H3M17 18H3M21 6H3"/>',
    'reset': '<path d="M3 12a9 9 0 1 1 9 9 9.75 9.75 0 0 1-6.74-2.74L3 15"/><path d="M3 21v-6h6"/>',
    'instances': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    'family': '<path d="M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4"/>',
}

def module_menu(id, label, title, icon, rows, cls='module-card-menu'):
    return (f'<button type="button" class="{cls}" data-menu="{id}" aria-controls="{id}" aria-expanded="false" '
            f'aria-haspopup="menu" aria-label="{label}" title="{label}">{outline(MODULE_ICONS[icon])}'
            + (module_text('fields.addModule.buttonLabel') if icon == 'add' else '')
            + f'</button><div id="{id}" class="context-menu module-menu" role="menu" hidden>'
            f'<div class="menu-label" role="presentation">{title}</div>{rows}</div>')

def module_option(label, role='menuitem', checked=False, why='', attrs=''):
    state = '' if role == 'menuitem' else f' aria-checked="{str(checked).lower()}"'
    checkmark = '✓' if checked else ''
    disabled = f' disabled title="{why}"' if why else ''
    return (f'<button class="hinted" type="button" role="{role}"{state}{disabled} {attrs}>'
            f'<span class="check" aria-hidden="true">{checkmark}</span><span class="name">{label}</span></button>')

def module_card(id, name, settings, *, shown=True, enabled=True, opened=False, simple=False,
                hidden_module=False, family=False, unavailable=''):
    safe_name = html.escape(name)
    presets = module_text('fields.preset.title')
    preset_rows = ''.join(module_option(module_text(key),attrs=f'data-preset="{kind}"')
                          for key,kind in [('fields.preset.import','import'),('fields.preset.saveNew','save')])
    instance_rows = ''.join(module_option(module_text('fields.instance.'+key),
                              why=module_text(reason) if reason else '',attrs=f'data-instance-action="{action}"')
                              for key,action,reason in [
        ('new','new',''),('duplicate','duplicate',''),('rename','rename',''),
        ('moveUp','up','fields.instance.first'),('moveDown','down','fields.instance.last'),
        ('delete','delete','fields.instance.cannotDeleteFirst')])
    families = ''
    if family:
        label = 'Tone mapper'
        choices = module_option('AgX','menuitemradio',True,attrs='data-family-option="agx"')
        choices += module_option('Sigmoid','menuitemradio',attrs='data-family-option="sigmoid"')
        families = module_menu(id+'-family',module_text('fields.family.switch',label=label),
                               module_text('fields.family.moduleFor',label=label),'family',choices)
    tags = ''.join(f'<span class="module-card-tag" title="{module_text(key+"Hint")}">{module_text(key)}</span>'
                   for use,key in [(hidden_module,'fields.module.hidden'),(simple,'fields.module.simple')] if use)
    setting_names = html.escape('|'.join(label for label,*_ in settings))
    sliders = ''.join(sl(label,low,high,value,default,style,step)
                      for label,low,high,value,default,style,step in settings)
    body = f'<div class="collapse{" open" if opened else ""}" id="{id}-body"><div><div class="module-card-body">{sliders}</div></div></div>'
    return (f'<div id="{id}" class="module-card{"" if enabled else " off"}" data-module-name="{safe_name}" '
            f'data-module-settings="{setting_names}" {"hidden" if not shown else ""}>'
            f'<div class="module-card-head"><input class="switch" type="checkbox" aria-label="{module_text("fields.module.onOff",name=name)}"'
            + (' checked' if enabled else '') + (f' disabled title="{unavailable}"' if unavailable else '')
            + f'><span class="module-card-title">{safe_name}</span>{families}{tags}'
            + module_menu(id+'-presets',module_text('fields.preset.for',name=name),presets,'presets',preset_rows)
            + f'<button type="button" class="module-card-reset" data-reset-scope=".module-card" title="{module_text("fields.module.resetHint")}" '
              f'aria-label="{module_text("fields.module.reset",name=name)}">{outline(MODULE_ICONS["reset"])}</button>'
            + module_menu(id+'-instances',module_text('fields.instance.instancesOf',name=name),safe_name,'instances',instance_rows)
            + f'<button class="module-card-fold" type="button" data-collapse="{id}-body" aria-expanded="{str(opened).lower()}" '
              f'aria-controls="{id}-body" aria-label="{safe_name}">{CH if opened else CH.replace("chevron open","chevron")}</button>'
            + '</div>'+body+'</div>')

MODULE_GROUPS = [
    ('Basic', [('exposure','Exposure', [('Exposure',-5,5,0.35,0,'ev',0.01),
                                        ('Black level correction',-0.1,0.1,0,0,'ev',0.001)]),
               ('tone-equalizer','Tone equalizer',[('Exposure',-4,4,0,0,'ev',0.01)]),
               ('white-balance','White balance',[('Temperature',2000,15000,5000,5000,'kelvin',100)]),
               ('color-calibration','Color calibration',[('Input saturation',-100,100,0,0,'pct',1)])]),
    ('Tone Curve',[('agx','AgX',[('Exposure',-4,4,0,0,'ev',0.01),('Contrast',0,200,100,100,'pct',1)]),
                   ('tone-curve','Tone curve',[('Contrast',0,200,100,100,'pct',1)])]),
    ('HSL / Color',[('color-zones','Color zones',[('Saturation',-100,100,0,0,'pct',1)])]),
    ('B&W',[('monochrome','Monochrome',[('Highlights',0,100,0,0,'pct',1)])]),
    ('Color Grading',[]),
    ('Detail',[('diffuse','Diffuse or sharpen',[('Iterations',1,20,1,1,'int',1)]),
               ('sharpen','Sharpen',[('Radius',0,12,2,2,'ev',0.01)])]),
    ('Lens Corrections',[('lens','Lens correction',[('Scale',50,200,100,100,'pct',1)])]),
    ('Transform',[('rotate','Rotate and perspective',[('Rotation',-180,180,0,0,'ev',0.01)])]),
    ('Effects',[('bloom','Bloom',[('Strength',0,100,25,25,'pct',1),('Exposure',0,100,0,0,'pct',1)]),
                ('grain','Grain',[('Strength',0,100,25,25,'pct',1)])]),
    ('Technical',[('raw-point','Raw black/white point',[('White point',0,65535,16383,16383,'int',1)])]),
]

def module_order_tool(photo=True):
    order = module_text('dialogs.moduleOrder.title')
    disabled = '' if photo else ' disabled'
    return (f'<button type="button" class="tool" title="{order}" aria-label="{order}" data-dialog="audit-order"{disabled}>'
            f'{outline(MODULE_ICONS["order"])}</button>')

def advanced():
    groups = []
    for i,(group,modules) in enumerate(MODULE_GROUPS):
        group_id = f'adv-group-{i}'
        opened = group in ('Basic','Color Grading')
        choices, cards = [], []
        safe_group = html.escape(group)
        for key,name,settings in modules:
            id = f'adv-{key}'
            on_photo = key in ('exposure','tone-equalizer')
            unavailable = module_text('fields.advanced.notApplicable') if key == 'raw-point' else ''
            disabled_reason = module_text('fields.addModule.alreadyOn') if on_photo else unavailable
            choices.append(module_option(html.escape(name),'menuitemcheckbox',on_photo,disabled_reason,
                           f'data-add-module="{id}" data-group-title="{safe_group}" data-unavailable="{unavailable}" '
                           f'data-shown-hint="{module_text("fields.addModule.alreadyOn")}"'))
            cards.append(module_card(id,name,settings,shown=on_photo,enabled=key!='tone-equalizer',
                         opened=key=='exposure',simple=key=='exposure',family=key=='agx',unavailable=unavailable))
        content = ''.join(cards)
        if choices:
            content += '<div class="add-module">'+module_menu(group_id+'-add',module_text('fields.addModule.button',group=group),
                module_text('fields.addModule.darktableModules'),'add',''.join(choices),'add-module-button')+'</div>'
        else:
            content += f'<div class="advanced-empty">{module_text("fields.advanced.noModules")}</div>'
        groups.append('<section class="panel adjust">' + panel_head(safe_group, group_id, opened, group='advanced-groups') +
                      f'<div class="collapse{" open" if opened else ""}" id="{group_id}"><div><div class="panel-body">{content}</div></div></div></section>')
    title = module_text('fields.advanced.search')
    search_icon = outline('<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>', 2.2)
    clear_icon = outline('<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>', 2.2)
    search = ('<div class="advanced-search"><div class="advanced-search-field">'
              + search_icon
              + f'<input class="field" type="search" role="combobox" aria-label="{title}" placeholder="{title}" '
                f'aria-autocomplete="list" aria-expanded="false" aria-controls="advanced-search-results" spellcheck="false">'
                '<button type="button" class="advanced-search-clear" aria-label="Clear search" hidden>'
              + clear_icon + '</button></div>' + module_order_tool() +
              '<div id="advanced-search-results" class="context-menu module-menu advanced-search-results" role="listbox" hidden></div></div>')
    return ('<div class="advanced-stack" data-advanced><div class="panel-head"><h1>Adjustments</h1></div>'
            +search+''.join(groups)+'</div>')

PIPETTE='<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 9-8.4 8.4a2 2 0 0 0-.6 1.4V21h2.2a2 2 0 0 0 1.4-.6L15 12"/><path d="m18 9 1.4-1.4a2.1 2.1 0 1 0-3-3L15 6"/><path d="m9 6 9 9"/></svg>'
def point_pick(fill):
    """PointPickIcon: the pipette carrying a dot of the tone it picks."""
    return ('<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'
            '<g transform="translate(-1.2 -1.2) scale(0.9)"><path d="m12 9-8.4 8.4a2 2 0 0 0-.6 1.4V21h2.2a2 2 0 0 0 1.4-.6L15 12"/>'
            '<path d="m18 9 1.4-1.4a2.1 2.1 0 1 0-3-3L15 6"/><path d="m9 6 9 9"/></g>'
            f'<circle cx="18.6" cy="18.6" r="4.4" fill="{fill}" stroke="currentColor" stroke-width="1.6"/></svg>')
WAND='<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72"/><path d="m14 7 3 3"/><path d="M5 6v4"/><path d="M19 14v4"/><path d="M10 2v2"/><path d="M7 8H3"/><path d="M21 16h-4"/><path d="M11 3H9"/></svg>'
C.append(comp('c-module','Molecule','Module card (source only)','A darktable module with a switch, fold button, and module actions.',
 [('States','On, off, folded, and a 1.2s highlight when revealed. Hidden and Simple are the only tags.'),
  ('Action buttons','Pick-from-image and auto actions are borderless <code>.row-action</code> icon buttons on the row they set, just before the value (the shared Slider’s action slot): a pipette for picking from the image, a wand for auto, a spinner while busy. A picker waiting for the photo is lit (<code>.on</code>, <code>aria-pressed</code>); pressing it again cancels. Actions for a whole section sit at the end of its heading (camera: read exposure; sun: optimize luma; droplet: neutralize colors); graph actions share one right-aligned strip. Dim until the row is hovered or focused. Each pairs <code>title</code> (the mouse over) with <code>aria-label</code>; a disabled button keeps its title; the black, gray and white point pickers carry a dot of their tone on the pipette.'),
  ('Accessibility','A fold button with aria-expanded and aria-controls is recommended here. The app uses a clickable head.'),
  ('Source','ModuleCard.tsx, PresetMenu.tsx, InstanceMenu.tsx, FamilySwitch.tsx; styles.css:2945, 3140–3164')],
 [ex('Expanded module with a switch and actions','<div class="module-specimen">'+module_card(
     'mc-balance','color balance rgb',[('Vibrance',-100,100,20,0,'pct',1),('Contrast',-100,100,-10,0,'pct',1)],
     opened=True,hidden_module=True)+'</div>',dcls='on-card'),
  ex('Row actions on a slider, a section heading and a graph strip',
     '<div class="module-specimen">'
     '<div class="module-card-section section-row"><span>Input exposure range</span>'
     f'<button class="row-action" title="Auto tune levels" aria-label="Auto tune levels">{WAND}</button>'
     '<button class="row-action" aria-busy="true" title="Working…" aria-label="Working…"><span class="spin-inline"></span></button></div>'
     '<div class="slider has-action"><label>White relative exposure</label>'
     f'<button class="row-action" title="Pick the white point" aria-label="Pick the white point">{point_pick("#ffffff")}</button>'
     '<span class="value">4.00 EV</span><input type="range" min="0" max="100" value="33" aria-label="White relative exposure"></div>'
     '<div class="row-actions">'
     f'<button class="row-action" title="Pick black point from image" aria-label="Pick black point from image">{point_pick("#000000")}</button>'
     f'<button class="row-action" title="Pick medium gray point from image" aria-label="Pick medium gray point from image">{point_pick("#808080")}</button>'
     f'<button class="row-action on" aria-pressed="true" title="Pick white point from image" aria-label="Pick white point from image">{point_pick("#ffffff")}</button>'
     '</div></div>',dcls='on-card'),
  ex('Exposure area mapping', f'<div class="module-specimen"><div class="slider has-action"><label>Exposure</label><button class="row-action" title="Set the exposure adjustment using the selected area" aria-label="Pick color from image">{PIPETTE}</button><span class="value">0.70 EV</span><input type="range" min="-18" max="18" value="1" aria-label="Exposure"></div><div class="module-card-section">Area exposure mapping</div><div class="choice-row"><span>Area mode</span><div class="segmented small" data-single><button class="active" aria-pressed="true">Correction</button><button aria-pressed="false">Measure</button></div></div><div class="choice-row"><span>Input</span><span class="exposure-lightness-swatch" style="background:rgb(101,101,101)"></span><span>42.5%</span></div><div class="choice-row"><span>Target</span><span class="exposure-lightness-swatch" style="background:rgb(119,119,119)"></span></div><label>Lightness <input type="range" min="0" max="100" value="50" aria-label="Lightness"></label></div>',dcls='on-card')],
 'Use the Instances menu to change the order of instances.','Add a drag handle or a modified badge.',seen='source only'))
C.append(comp('c-pref','Molecule','Preferences row and card','Setting name and hint on the left, control on the right.',[('Copy','Label Sentence case; summary one sentence with a period; hint lowercase, no period (two styles).'),('A11y','Hints use <code>--text-3</code> (4.5:1+ on card and inset in Dark, Light, Graphite, Slate, and Warm Ash).'),('Source','PrefsUI.tsx PrefRow; styles.css:2480-2498')],
 [ex('Rows','<div class="pref-card" style="width:100%;max-width:560px"><h4>Editing</h4><div class="pref-row"><div class="pref-label"><span class="pref-label-heading">Editing mode</span><span class="pref-hint">Simple sliders, or darktable’s modules.</span></div><div class="pref-control"><div class="segmented small" data-single style="width:150px"><button class="active" aria-pressed="true">Simple</button><button aria-pressed="false">Advanced</button></div></div></div><div class="pref-row"><div class="pref-label"><span class="pref-label-heading">Language</span><span class="pref-hint">interface language; takes effect when Immage next starts</span></div><div class="pref-control"><select class="select" aria-label="Language"><option>System default</option></select></div></div><div class="pref-row"><div class="pref-label"><span class="pref-label-heading">Include subfolders</span></div><div class="pref-control"><input type="checkbox" class="switch" aria-label="Include subfolders"></div></div></div>','stack','on-panel'),
  ex('Switch with a related action',
     '<div class="pref-card" style="width:100%;max-width:560px"><h4>Auto Cull</h4>'
     + pref_row('Learn from my reviews (experimental)',
                '<input type="checkbox" class="switch" aria-label="Learn from my reviews (experimental)">'
                '<button class="btn small">Forget</button>',
                'Learning is off.', 'Turn on learning to use your reviewed sets when ranking similar photos.')
     + '</div>', 'stack', 'on-panel')],
 'One control per row; hint explains the effect.','Put two unrelated controls in one row.'))
C.append(comp('c-menu','Molecule → Organism','Menu, submenu, select menu','Right-click menus (with Edit In), dropdown picker, menubar menus.',[('Behavior','Opens on click/right-click (Shift+F10 here); arrows move; → opens submenu; Esc closes and returns focus.'),('Copy','Title Case; ellipsis when a dialog follows; shortcut hints right-aligned.'),('A11y','Three visual variants of one thing (cleanup #4).'),('Source','FileMenu.tsx, SelectMenu.tsx, MenuBar.tsx; styles.css:2099-2123, 2965')],
 [ex('Right-click the thumbnail, or focus it and press Shift+F10','<div style="position:relative;min-height:545px;width:100%"><button class="thumb active" data-context="ctx1" aria-haspopup="menu" aria-label="Frame 01.ARW"><div class="thumb-head"><span class="thumb-name">Frame 01</span><span class="thumb-type">ARW</span></div><div class="thumb-image"><div class="pic"></div></div><div class="thumb-foot"></div></button><p class="note-plain">Last action: <span id="ds-ctx-status">none</span></p><div class="context-menu" id="ctx1" role="menu" hidden><div class="has-sub"><button role="menuitem" aria-haspopup="menu">Rating</button><div class="context-menu submenu" role="menu"><button role="menuitem" data-say="0 stars">0 stars</button><button role="menuitem" data-say="1 stars">1 star</button><button role="menuitem" data-say="2 stars">2 stars</button><button role="menuitem" data-say="3 stars">3 stars</button><button role="menuitem" data-say="4 stars">4 stars</button><button role="menuitem" data-say="5 stars">5 stars</button></div></div><div class="has-sub"><button role="menuitem" aria-haspopup="menu">Color Label</button><div class="context-menu submenu" role="menu"><button role="menuitem" data-say="Red">Red</button><button role="menuitem" data-say="Yellow">Yellow</button><button role="menuitem" data-say="Green">Green</button><button role="menuitem" data-say="Blue">Blue</button><button role="menuitem" data-say="Purple">Purple</button></div></div><button class="hinted" role="menuitem" data-say="Pick"><span class="name">Pick</span><span class="hint">P</span></button><button class="hinted" role="menuitem" data-say="Reject"><span class="name">Reject</span><span class="hint">X</span></button><button class="hinted" role="menuitem" data-say="Keywords…"><span class="name">Keywords…</span><span class="hint">K</span></button><div class="menu-sep" role="separator"></div><div class="has-sub"><button role="menuitem" aria-haspopup="menu">Edit In</button><div class="context-menu submenu" role="menu"><button role="menuitem" data-say="Set Up Plugins...">Set Up Plugins...</button></div></div><div class="menu-sep" role="separator"></div><button role="menuitem" data-say="Move to Folder...">Move to Folder...</button><button role="menuitem" data-say="Copy to Folder...">Copy to Folder...</button><button role="menuitem" data-say="Rename...">Rename...</button><button role="menuitem" data-say="Adjust Capture Time...">Adjust Capture Time...</button><button role="menuitem" data-say="Create Virtual Copy">Create Virtual Copy</button><div class="menu-sep" role="separator"></div><button role="menuitem" data-say="Show in Finder">Show in Finder</button><div class="menu-sep" role="separator"></div><button role="menuitem" disabled>Delete Rejected Photo...</button></div></div>',dcls='on-panel'),
  ex('Select menu (custom picker)','<div style="position:relative;min-height:170px"><button class="select" data-menu="sm1" aria-haspopup="listbox" aria-expanded="false" style="min-width:180px"><span class="select-value">AgX Default</span></button><div class="context-menu select-menu" id="sm1" role="listbox" hidden style="top:34px;left:0"><button role="option" aria-selected="true">AgX Default</button><button role="option" aria-selected="false">AgX Punchy</button><button role="option" aria-selected="false">Filmic</button></div></div>',dcls='on-card'),
  ex('Thin chevron and native stepper (number field inferred)','<label>Language <select class="select v-chevron"><option>System default</option><option>English</option></select></label><label>Target <input class="field" type="number" value="2" min="1" max="8"></label>',dcls='on-card')],
 'Return focus to the invoker when a menu closes.','Nest submenus more than one level.'))
C.append(comp('c-search','Molecule','Search field and keyword chips','Find box; keyword entry with removable chips.',[('Behavior','Enter adds a chip; × removes and returns focus to the field.'),('Source','FindPanel.tsx, Keywording.tsx, KeywordSuggestions.tsx, CullKeywordsDialog.tsx; styles.css:2191, 908-918, .kw-suggested')],
 [ex('Keyword chips and expanded Keywording (inferred)','<div style="width:300px"><input class="field" style="width:100%;margin-bottom:8px" placeholder="add keyword" aria-label="Add keyword" data-kw-add="kwc"><div class="kw-chips" id="kwc"><span class="kw-chip"><span>desert</span><button type="button" aria-label="Remove desert">×</button></span><span class="kw-chip"><span>sunset</span><button type="button" aria-label="Remove sunset">×</button></span></div></div>',dcls='on-card'),
  ex('Suggested keywords: dashed until clicked; × dismisses','<div style="width:300px"><div class="kw-chips"><span class="kw-chip kw-suggested"><button type="button" class="kw-suggested-add" aria-label="Add keyword beach">beach</button><button type="button" aria-label="Dismiss suggestion beach">×</button></span><span class="kw-chip kw-suggested"><button type="button" class="kw-suggested-add" aria-label="Add keyword sunset to 14 photos">sunset<span class="kw-suggested-count">14/20</span></button><button type="button" aria-label="Dismiss suggestion sunset">×</button></span></div></div>',dcls='on-card'),
  ex('Keyword toggles (Keyword keepers): solid and checked is written on Apply, dashed is not','<div class="kw-chips" style="width:300px"><button type="button" class="kw-chip kw-word" aria-pressed="true"><span aria-hidden="true">✓</span>bird</button><button type="button" class="kw-chip kw-word" aria-pressed="false"><span aria-hidden="true">✓</span>lake</button></div>',dcls='on-card')],
 'Name the remove buttons ("Remove desert").','Use × with no accessible name.'))
C.append(comp('c-graphs','Molecule','Histogram and point curve','Read tones (histogram with clip toggles) and shape them (curve).',[('Behavior','Curve: drag points, click to add, drag off or double-click a point to remove, double-click empty area resets. Keyboard (added here): Tab to a point, arrows move, Delete removes.'),('A11y','The app\'s curve points are not keyboard reachable (ContrastEqualizer uses role=slider; PointCurve does not).'),('Source','HistogramView.tsx, histogram.ts:95, PointCurve.tsx, tonecurve.ts; styles.css:256-289, 570-589, 1208')],
 [ex('Histogram',histogram(),dcls='on-panel'),
  ex('Point curve RGB channels (inferred)','<div style="width:260px"><div class="segmented small" data-single data-curve-channel="crv1" style="margin-bottom:8px"><button class="active" aria-pressed="true" data-value="rgb">RGB</button><button aria-pressed="false" data-value="ch0">R</button><button aria-pressed="false" data-value="ch1">G</button><button aria-pressed="false" data-value="ch2">B</button></div><svg class="curve" id="crv1" data-curve data-points="[[0,0],[0.25,0.2],[0.75,0.82],[1,1]]" data-readout="crv1o" aria-label="Tone curve"></svg><p class="note-plain" id="crv1o"></p></div>',dcls='on-card'),
  ex('RGB levels and photo pickers', '<div style="width:260px"><svg class="curve" viewBox="0 0 260 70" aria-label="RGB levels"><path d="M65 0 V70 M130 0 V70 M195 0 V70" stroke="var(--border)" fill="none"/><path d="M12 0 V62 M130 0 V62 M248 0 V62" stroke="var(--text-2)" fill="none"/><path d="M7 70 L12 62 L17 70 M125 70 L130 62 L135 70 M243 70 L248 62 L253 70" stroke="var(--text-2)" fill="none"/></svg><button class="btn">Pick black point from image</button><button class="btn">Pick medium gray point from image</button><button class="btn">Pick white point from image</button><button class="btn">Auto levels</button><button class="btn">Auto region</button></div>',dcls='on-card'),
  ex('Tone equalizer exposure histogram', '<svg class="curve" viewBox="0 0 256 128" role="img" aria-label="Exposure histogram behind a tone correction curve" style="width:260px"><path d="M0 128 L0 121 16 116 32 111 48 101 64 73 80 56 96 70 112 83 128 77 144 53 160 19 176 47 192 93 208 111 224 113 240 119 256 125 V128 Z" fill="var(--text-2)" opacity=".38"/><path class="line" d="M0 64 C48 59 73 43 112 43 S175 68 211 68 S241 63 256 64" fill="none"/></svg>',dcls='on-card')],
 'Offer numeric entry for points.','Make a curve point pointer-only.'))
C.append(comp('c-look','Molecule','Look pad, slider layer and color squares','Basic\'s Look pad sets the photo\'s overall character with one dot; the sliders it adds to show where it takes them with an orange knob; Main colors shows the photo\'s main colors as small squares.',[('Anatomy','Pad: 3:2 live map, one photo across the pad with each ninth of it as that part of the pad makes it, faint lines between the parts, dashed center lines and a line from the center to the dot, a 1px edge always drawn (renders at the view\'s size; a drag shows their blend over the photo at once); a dark pill at the bottom counts them while they render ("Preparing live preview 4 of 9"); an 18px ring handle, uppercase side names around it (Bright, Dark, Soft, Sharp), the active ones lit with their amount. Slider layer: one knob at the value the photo gets (the slider\'s own plus the pad\'s) in <code>--look-layer</code>, a ring, or filled with Filled sliders on, dragged as a plain slider\'s knob, and a 3px <code>--look-layer</code> bar from 0 to it; the readout shows that value in orange and the tooltip its two parts. A Reset button under the pad. Squares: 64px, lightness up, richness right, a 12px dot in the shaded color, the full name under each, a RemoveButton on the corner (on hover or focus, always on touch screens); a dashed tile with the Plus icon picks a color on the photo.'),('Behavior','Pad: drag or click; ⌥-drag moves a fifth as far; arrows 1, Shift+arrows 10; double-click or Delete resets. Squares: the same, writing the HSL panel\'s Luminance and Saturation.'),('A11y','Pad and each square are <code>role="slider"</code> with a translated <code>aria-valuetext</code> ("Bright 62 · Sharp 30", "Lightness +20, richness +40"); side names are <code>aria-hidden</code>. The orange is darker on light themes; the share is in the readout\'s <code>aria-label</code>. RTL mirrors left and right.'),('Source','LookPad.tsx, lookPadModel.ts, ColorSquares.tsx, palette.ts, Controls.tsx (SliderWidget <code>layer</code>); styles.css ".look-pad", ".color-square", ".layered"')],
 [ex('Look pad','<div style="width:260px;display:grid;grid-template-columns:16px 1fr 16px;gap:3px;align-items:center;font-size:10px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--text-3);text-align:center"><span style="grid-column:2;color:var(--text)">Bright <b style="font-weight:500">62</b></span><span style="grid-column:1;grid-row:2;writing-mode:vertical-rl;transform:rotate(180deg)">Soft</span><div role="slider" tabindex="0" aria-label="Look pad: up Bright, down Dark, left Soft, right Sharp" aria-valuetext="Bright 62 · Sharp 30" style="grid-column:2;grid-row:2;position:relative;aspect-ratio:3/2;border-radius:9px;overflow:hidden;outline:1px solid var(--text-3);outline-offset:1px;background:var(--inset)"><span aria-hidden="true" style="position:absolute;inset:0;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);gap:1px;background:rgba(255,255,255,.35)"><span style="background:hsl(210 30% 68%)"></span><span style="background:hsl(210 40% 68%)"></span><span style="background:hsl(210 50% 68%)"></span><span style="background:hsl(210 30% 50%)"></span><span style="background:hsl(210 40% 50%)"></span><span style="background:hsl(210 50% 50%)"></span><span style="background:hsl(210 30% 32%)"></span><span style="background:hsl(210 40% 32%)"></span><span style="background:hsl(210 50% 32%)"></span></span><svg aria-hidden="true" viewBox="-100 -100 200 200" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%"><line x1="0" y1="-100" x2="0" y2="100" stroke="#fff" stroke-opacity=".7" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/><line x1="-100" y1="0" x2="100" y2="0" stroke="#fff" stroke-opacity=".7" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/><line x1="0" y1="0" x2="30" y2="-62" stroke="#fff" stroke-width="2" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg><span style="position:absolute;inset-inline-start:65%;top:19%;width:18px;height:18px;margin:-9px;border:2px solid #fff;border-radius:50%;background:rgba(255,255,255,.15);box-shadow:0 0 0 1px rgba(0,0,0,.45)"></span></div><span style="grid-column:3;grid-row:2;writing-mode:vertical-rl;color:var(--text)">Sharp <b style="font-weight:500">30</b></span><span style="grid-column:2;grid-row:3">Dark</span></div><div class="slider" style="margin-top:10px"><label>Strength</label><span class="value">150%</span><input type="range" min="50" max="200" step="5" value="150" aria-label="Strength"></div>',dcls='on-panel'),
  ex('Slider with the pad\'s share','<div style="width:260px"><div class="slider compact"><label><span>Shadows</span></label><input type="range" min="-100" max="100" value="58" class="layered" style="--layer-from:.5;--layer-to:.79" title="Yours +12, Look pad +46" aria-label="Shadows"><span class="value layered" aria-label="Shadows +58, Look pad adds +46">+58</span></div></div>',dcls='on-panel'),
  ex('Slider with the pad\'s share, Filled sliders on','<div data-filled-sliders style="width:260px"><div class="slider compact"><label><span>Shadows</span></label><input type="range" min="-100" max="100" value="58" class="zeroed layered" style="--zero:.5;--layer-from:.5;--layer-to:.79" aria-label="Shadows"><span class="value layered" aria-label="Shadows +58, Look pad adds +46">+58</span></div><div class="slider compact"><label><span>Fine details</span></label><input type="range" min="-1" max="5" value="0.42" step="0.01" class="zeroed" style="--zero:.1667" aria-label="Fine details"><span class="value">0.42</span></div></div>',dcls='on-panel'),
  ex('Color squares','<div style="display:flex;gap:8px;align-items:flex-start"><div style="display:grid;gap:3px;width:56px;position:relative">'+remove_button('Remove Blue','color-square-remove')+'<div role="slider" tabindex="0" aria-label="Blue: up lighter, down darker, right richer, left more muted" aria-valuetext="Lightness +20, richness +40" style="position:relative;width:56px;aspect-ratio:1;border-radius:6px;background:linear-gradient(180deg,rgba(255,255,255,.55),transparent 50%,rgba(0,0,0,.6)),linear-gradient(90deg,#7f8a99,#2f7fe0)"><span style="position:absolute;inset-inline-start:70%;top:40%;width:12px;height:12px;margin:-6px;border:2px solid #fff;border-radius:50%;background:#4d95f0"></span></div><span style="font-size:12px;color:var(--text-2)">Blue</span></div><div style="display:grid;gap:3px;width:56px"><div role="slider" tabindex="0" aria-label="Red: up lighter, down darker, right richer, left more muted" aria-valuetext="Lightness 0, richness 0" style="position:relative;width:56px;aspect-ratio:1;border-radius:6px;background:linear-gradient(180deg,rgba(255,255,255,.55),transparent 50%,rgba(0,0,0,.6)),linear-gradient(90deg,#8a7a74,#b5482c)"><span style="position:absolute;inset-inline-start:50%;top:50%;width:12px;height:12px;margin:-6px;border:2px solid #fff;border-radius:50%;background:#9c5a45"></span></div><span style="font-size:12px;color:var(--text-2)">Red</span></div><button type="button" aria-label="Add a color" style="width:56px;height:56px;border:1px dashed var(--track);border-radius:6px;background:none;color:var(--text-2);display:grid;place-items:center"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" width="16" height="16"><path d="M5 12h14M12 5v14"/></svg></button></div>',dcls='on-panel')],
 'Let the pad work as a layer: show its share on each slider it moves, and keep the user\'s values.','Move the user\'s sliders from the pad, or show a pad map rendered without the current edit.'))
C.append(comp('c-dialog','Organism','Dialog','Confirm, choose or configure, blocking the window.',[('Anatomy','<code>.modal-head h2</code>, <code>.modal-body</code>, <code>.modal-foot</code> (Cancel, then primary on the right).'),('Behavior','Focus moves in; Tab trapped; Esc and outside click cancel; focus returns to the opener.'),('Copy','Title says the action; body says the consequence; buttons repeat the verb ("Reset", not "OK").'),('A11y','Two implementations in the app; some div dialogs lack role=dialog and a trap (cleanup #4). New dialogs (Edit In, plan v2) use a 2px <code>--focus</code> ring with a 2px offset on footer buttons (<code>.modal .btn:focus-visible</code>).'),('Source','ResetPhotosDialog.tsx, RenameDialog.tsx:132-150, App.tsx:9058-9110; styles.css:1009-1065')],
 [ex('Reset Photos confirmation (inferred)','<div class="ds-frame short" style="background:var(--window)"><div style="padding:16px"><button class="btn" data-dialog="dlg1">Reset photo…</button></div><div class="modal-backdrop" id="dlg1" hidden><div class="modal" role="dialog" aria-modal="true" aria-labelledby="dlg1t" aria-describedby="dlg1d"><div class="modal-head"><h2 id="dlg1t">Reset photo</h2></div><div class="modal-body"><p id="dlg1d">Reset edits on this photo? Its edit history will be discarded and it will return to unedited.</p><label class="row check"><input type="checkbox"> Don’t show this confirmation again</label></div><div class="modal-foot"><button class="btn" data-close="cancel" data-autofocus>Cancel</button><button class="btn danger" data-close="ok">Reset</button></div></div></div></div>','stack')],
 'Default focus to the safe choice for destructive dialogs.','Use "OK"; name the action.'))
C.append(comp('c-prefs','Organism','Preferences sheet','The app\'s settings, tabbed, applying immediately.',[('Behavior','Vertical tabs; arrows move between tabs here (app tabs are plain buttons, cleanup #6). Done closes.'),('AI models','Model-card titles, license and size chips, and status labels wrap onto separate rows instead of overlapping. Heal\'s Set up in Preferences action appears only while LaMa is missing and scrolls directly to its card.'),('Copy','Footer note "changes apply as you make them".'),('Source','Preferences.tsx, ModulePrefs.tsx, ModelCard.tsx and aiModels.css; styles.css:2462–2494, 2878–2882')],
 [ex('Click or arrow through tabs',preferences(),'stack')],
 'Apply instantly and say so.','Add a second Save button to an instant sheet.'))
C.append(comp('c-timeline','Molecule','Grid timeline','The dates of the photos in the Library grid, to point at, click or drag to.',
 [('Source','GridTimeline.tsx, timeline.ts; styles.css .grid-timeline'),('Where','The end edge of the grid, in place of its scrollbar. A .tool button before Statistics turns it on'),('Keyboard','Up, Down, Home, End'),('States','label and dot .lit for the date shown; months, days and times fill long stretches; button .on inset with the accent, disabled for searches and reviews')],
 [ex('Pointing at June 2016','<div style="position:relative;height:200px;width:220px;background:var(--window)"><div class="grid-timeline" role="slider" tabindex="0" aria-label="Timeline" aria-orientation="vertical" aria-valuemin="0" aria-valuemax="100" aria-valuenow="20" aria-valuetext="Mar 2017"><span class="grid-timeline-dot" style="top:14px"></span><span class="grid-timeline-dot" style="top:26px"></span><span class="grid-timeline-dot" style="top:38px"></span><span class="grid-timeline-dot" style="top:50px"></span><span class="grid-timeline-dot" style="top:62px"></span><span class="grid-timeline-dot" style="top:74px"></span><span class="grid-timeline-dot" style="top:86px"></span><span class="grid-timeline-dot lit" style="top:96px"></span><span class="grid-timeline-dot" style="top:110px"></span><span class="grid-timeline-dot" style="top:122px"></span><span class="grid-timeline-dot" style="top:134px"></span><span class="grid-timeline-dot" style="top:146px"></span><span class="grid-timeline-dot" style="top:158px"></span><span class="grid-timeline-dot" style="top:170px"></span><span class="grid-timeline-dot" style="top:182px"></span><span class="grid-timeline-label" style="top:14px">2018</span><span class="grid-timeline-label" style="top:42px">2017</span><span class="grid-timeline-label lit" style="top:74px">2016</span><span class="grid-timeline-label" style="top:128px">2014</span><span class="grid-timeline-label" style="top:160px">2012</span><span class="grid-timeline-now" style="top:50px"></span><span class="grid-timeline-tag" style="top:122px">Jun 2016<small>38 photos</small></span></div></div>')],
 'Show it only for photos in date order. Leave out labels that would touch.','Do not put it over a ranked search. Do not let the tag take pointer events.',seen='production'))
C.append(comp('c-shell','Organism','App shell: panels, rail, toolbar, filmstrip, drawer','Window layout: Library | viewer + filmstrip | Adjustments | rail.',[('Layout','Grid 300 · 8 · 1fr · 8 · 360 (scaled down here), 8px gutters, panels r14 on <code>--window</code>.'),('Behavior','Floating filmstrip drawer slides 0.22s.'),('Source','App.tsx; styles.css:60-88, 590, 753, 1226, 1398')],
 [ex('Editor workspace',shell(),'stack')],
 'Keep the photo the brightest thing on screen.','Add chrome color that competes with the image.'))
C.append(comp('c-banner','Organism','Update banner and tour card','Non-blocking corner notice; onboarding spotlight card.',[('Source','UpdateBanner.tsx, CameraBiasNotice.tsx, Tour.tsx; styles.css:1078, 1833-1847')],
 [ex('Seven-step tour',tour(),'stack'), ex('Update banner (inferred)','<div class="update-banner"><b>Immage 0.50.0 is available</b><p class="note-plain">Restart to update; the current photo is saved first.</p><div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn small">Later</button><button class="btn small on">Update</button></div></div>',dcls=''),
  ex('Photo notice','<div class="update-banner"><b>This photo was shot at -1 EV, so it opens darker.</b><p class="note-plain">Immage now keeps the exposure compensation set on your camera. You can change this later in Preferences › New Photos.</p><div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn small">Undo for new photos</button><button class="btn small on">Keep</button></div></div>',dcls='')],
 'Let the user dismiss and come back later.','Interrupt an edit with a modal update prompt.',seen='inferred from source'))

OM_SLIDERS = outline('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>')
OM_CAMERA = outline('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>')
OM_STOP = '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>'
OM_BADGE = '<span class="om-shutter-badge" aria-hidden="true"></span>'
CAMERA_TILES = ('<fieldset class="om-exposure-values" aria-label="Camera settings" style="inline-size:270px">'
    '<label class="om-exposure-row">'+outline('<circle cx="12" cy="13" r="8"/><path d="M12 13V9M10 2h4"/>')+
    '<span class="om-exposure-value" aria-hidden="true">1/125</span>'
    '<select class="om-exposure-select" aria-label="Shutter speed"><option>1/125</option><option>1/250</option></select></label>'
    '<label class="om-exposure-row"><span class="om-exposure-caption" aria-hidden="true">ISO</span>'
    '<span class="om-exposure-value" aria-hidden="true">400</span>'
    '<select class="om-exposure-select" aria-label="ISO"><option>400</option><option>800</option></select></label>'
    '<div class="om-exposure-row"><span class="om-exposure-caption">WB</span><span class="om-exposure-value">Auto</span></div>'
    '</fieldset>')
def om_shutter(run, badge=''):
    return ('<div class="om-shutter-pill"><span class="om-opt-box"><button type="button" class="btn om-opt-button" aria-label="Capture options">'+OM_SLIDERS+badge+'</button></span>'
        + f'<button type="button" class="om-take-photo{" om-stop-run" if run else ""}" aria-label="{"Stop" if run else "Take photo"}">{OM_STOP if run else OM_CAMERA}</button></div>')
def om_seg(labels, i):
    return '<div class="segmented small" role="group">'+''.join(f'<button type="button" class="{"active" if k==i else ""}" aria-pressed="{str(k==i).lower()}">{l}</button>' for k,l in enumerate(labels))+'</div>'
OM_OPTS = ('<div class="context-menu om-opt-menu" role="dialog" aria-label="Capture options">'
    '<div class="om-opt-row"><span class="om-opt-label">Self-timer</span>'+om_seg(['Off','2 s','10 s'],1)+'</div>'
    '<div class="om-opt-row"><span class="om-opt-label">Shots</span><input class="field" style="inline-size:72px;text-align:end" value="3" aria-label="Shots"></div>'
    '<div class="om-opt-row"><span class="om-opt-label">Interval (s)</span><input class="field" style="inline-size:72px;text-align:end" value="5" aria-label="Interval"></div>'
    '<div class="om-opt-row"><span class="om-opt-label">Bracketing</span>'+om_seg(['Off','3','5'],0)+'</div></div>')
OM_MORE = ('<div class="om-more-row-icons"><button type="button" class="btn om-more-button on" aria-label="Image quality">'+OM_SLIDERS+OM_BADGE+'</button>'
    '<button type="button" class="btn om-more-button" aria-label="Focus">'+OM_CAMERA+'</button></div>'
    '<div class="context-menu om-opt-menu om-more-menu" role="dialog" aria-label="Image quality"><div class="om-more-heading">Image quality</div>'
    '<fieldset class="om-more-group"><label class="om-more-row"><span class="om-more-name">Quality</span><select class="select" aria-label="Quality"><option>RAW + JPEG</option></select></label>'
    '<label class="om-more-row"><span class="om-more-name">White balance</span><select class="select" aria-label="White balance"><option>Auto</option></select></label></fieldset>'
    '<div class="om-more-note">Changes apply to the camera at once.</div></div>')
def om_tools(on_layers=False, on_grid=False, af_on=False):
    focus = ('<button type="button" class="tool" aria-label="AF-ON">'+outline('<path d="M4 8V5a1 1 0 0 1 1-1h3m8 0h3a1 1 0 0 1 1 1v3m0 8v3a1 1 0 0 1-1 1h-3m-8 0H5a1 1 0 0 1-1-1v-3"/><circle cx="12" cy="12" r="3"/>')+'</button>') if af_on else ''
    return ('<div class="om-live-group" role="group" aria-label="Live view"><div class="om-live-caption" aria-hidden="true">Live view</div><div class="om-live-tools">'+focus+
    '<button type="button" class="tool" aria-label="Rotate view">'+outline('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>')+'</button>'
    '<button type="button" class="tool" aria-label="Flip view" aria-pressed="false">'+outline('<path d="M12 3v18M8 7 3 17h5zM16 7l5 10h-5z"/>')+'</button>'
    f'<button type="button" class="tool{" on" if on_layers else ""}" aria-label="Overlay" aria-pressed="{str(on_layers).lower()}">'+outline('<path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5"/>')+'</button>'
    f'<button type="button" class="tool{" on" if on_grid else ""}" aria-label="Grid" aria-pressed="{str(on_grid).lower()}">'+outline('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>')+'</button>'
    '</div></div>')
OM_OVER = ('<div class="om-live-overlay-controls"><label class="om-overlay-row"><span>Opacity</span><input type="range" min="0" max="100" value="50"><output>50%</output></label>'
    '<label class="om-overlay-row"><span>Blend</span><select class="select"><option>Normal</option><option>Difference</option></select></label>'
    '<label class="om-overlay-split"><input type="checkbox" checked><span>Split view</span></label></div>')
OM_VIEW = ('<div class="om-live-view"><div class="photo-fake dusk" style="position:absolute;inset:0"></div>'
    '<svg class="om-live-grid" viewBox="0 0 300 200" preserveAspectRatio="none" aria-hidden="true"><line x1="100" y1="0" x2="100" y2="200"/><line x1="200" y1="0" x2="200" y2="200"/><line x1="0" y1="67" x2="300" y2="67"/><line x1="0" y1="133" x2="300" y2="133"/></svg>'
    '<div class="om-live-split" role="slider" tabindex="0" aria-label="Split position"><span></span></div></div>')
C.append(comp('c-tethering','Molecule → Organism','Tethering controls','Camera settings, capture options, and live view tools in the Camera card.',
 [('Camera tiles','<code>.om-exposure-values</code> shows settings from the camera in a three-column grid. A native select sits over each writable value. Read-only values remain visible. Unsupported settings are omitted and the other tiles keep their order.'),
  ('Capture options','<code>.om-opt-button</code> (48px round, beside the shutter) opens a <code>.context-menu.om-opt-menu</code> popover via <code>useCardMenu</code>: <code>.om-opt-row</code> label + segmented (self-timer, bracketing) or <code>NumberField</code> (shots, interval). Dot badge <code>.om-shutter-badge</code> (accent) when a sequence is set. While a sequence runs the shutter shows <code>.om-stop-run</code> with a square icon and acts as Stop.'),
  ('Film reference','Capture review opens Film scan with <strong>Prepare reference</strong>. Film scan lists the remaining steps above <strong>Save reference</strong> and shows the saved filename after saving.'),
  ('Status lines','<code>.om-session-frames</code> (frame count) and <code>.om-run-status</code> (one line, <code>flex: none</code>) sit above <code>.om-shutter-pill</code>.'),
  ('More settings','<code>.om-more-row-icons</code> of round 40px <code>.om-more-button</code> group icons; each opens an <code>.om-more-menu</code> popover of <code>.om-more-row</code> (label + select) rows in a <code>fieldset</code>, plus <code>.om-more-note</code>. The <code>.om-shutter-badge</code> dot marks a group that is on.'),
  ('Live view tools','<code>.om-live-group</code> with <code>.om-live-tools</code>: <code>.tool</code> buttons for rotate, flip, overlay (Layers) and grid; <code>.on</code> + <code>aria-pressed</code> when active. A momentary AF-ON button appears when the camera supports it. Overlay adds <code>.om-live-overlay-controls</code> (opacity slider, blend select, split checkbox) and a draggable <code>.om-live-split</code> handle in the view. Grid draws <code>.om-live-grid</code>: white 0.7-opacity non-scaling lines with a dark drop-shadow, and a grid type select.'),
  ('Source','CameraControls.tsx, CaptureOptions.tsx (<code>CaptureOptionsButton</code>), ShutterButton.tsx, MoreSettings.tsx (<code>GroupButton</code>), OmPreview.tsx (<code>om-live-tools</code>, <code>IconButton</code>), LiveOverlay.tsx (<code>OverlayControls</code>), LiveGrid.tsx, liveViewTransform.ts; styles.css <code>.om-*</code> blocks')],
 [ex('Camera tiles with writable shutter speed and ISO and read-only white balance',CAMERA_TILES,'stack','on-panel'),
  ex('Shutter pill: idle, sequence set, running',
     '<div class="om-run-status" role="status">Shot 2 of 3</div><div class="om-session-frames">12 frames this session</div>'+om_shutter(False)+om_shutter(False,OM_BADGE)+om_shutter(True),'stack','on-panel'),
  ex('Film reference actions and saved status',
     '<button class="btn small primary">Prepare reference</button>'
     '<div class="note-plain">Complete these steps to enable Save reference.'
     '<ol><li>In Border &amp; Photo Area, choose Pick Film Border and draw a box on the unexposed film border. This converts the negative.</li>'
     '<li>In Border &amp; Photo Area, choose Pick Photo Area and draw a box inside the picture.</li>'
     '<li>Use Crop &amp; Straighten to trim away the film border and apply the crop.</li></ol></div>'
     '<button class="btn small primary" disabled>Save reference</button>'
     '<p class="note-plain">Reference saved · Roll-0001.ORF</p>','stack','on-panel'),
  ex('Capture options popover (production)',OM_OPTS,'stack','on-panel'),
  ex('More settings: group icons and popover (production)',OM_MORE,'stack','on-panel'),
  ex('Live view tools, overlay on, with grid and split handle (production)',om_tools(True, True, af_on=True)+OM_OVER+OM_VIEW,'stack','on-panel')],
 'Keep options in one popover beside the shutter; show state with the dot badge, not extra rows.','Add a second control row under the shutter or let the status line wrap.',seen='source (production)'))
ASSIST_FIELD = ('<div class="pref-row"><div class="pref-label"><span class="pref-label-heading">Setup command</span>'
    '<span class="pref-hint">Run this command in a terminal to add Immage to Claude Code.</span></div>'
    '<div class="pref-control"><div class="copy-field"><input class="field" readonly dir="ltr" aria-label="Setup command" '
    'value="claude mcp add immage -- /path/to/Immage.AppImage mcp"><button type="button" class="btn small">Copy</button></div></div></div>')
ASSIST_IND = ('<div class="toolbar" style="position:relative"><div class="tool-group"><span class="assistant-indicator">'
    '<button type="button" class="tool" aria-haspopup="dialog" aria-label="Assistant connected" title="Assistant connected">'
    '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/></svg></button></span>'
    '<span class="assistant-indicator"><button type="button" class="tool on" aria-haspopup="dialog" aria-expanded="true" aria-label="Assistant connected"><span class="assistant-spinner" aria-hidden="true"></span></button></span></div></div>')
ASSIST_MENU = ('<div class="context-menu assistant-menu" role="dialog" aria-label="Assistant connected" style="position:static">'
    '<div class="assistant-line">Assistant connected: Claude Code</div>'
    '<div class="assistant-line assistant-sub" role="status">Editing the photo…</div>'
    '<div class="assistant-line assistant-sub warn" role="status">The assistant is waiting: finish or undo the Auto adjustment</div>'
    '<button type="button">Turn off</button></div>')
C.append(comp('c-assistant','Molecule','Assistant control','The Preferences setup command and the toolbar mark for a connected AI assistant.',
 [('Read-only field with Copy','<code>.copy-field</code> in a <code>.pref-row</code> control: a read-only <code>input.field</code> (selects its text on focus, <code>dir="ltr"</code>) and a <code>.btn.small</code> Copy that reads <strong>Copied</strong> for two seconds. Use it for a command or value the user copies, never for a value they edit. If the clipboard is blocked, the text stays selected.'),
  ('Toolbar indicator','<code>.assistant-indicator</code> holds a <code>.tool</code> button in the bottom toolbar, shown while an assistant is connected, and as a warning (<code>.warn</code>) after a Turn off that could not be saved. A <code>.assistant-spinner</code> replaces the icon while it works. It opens an <code>.assistant-menu</code> popover (<code>useCardMenu</code>): the assistant name as plain text cut to 40 characters, what it is doing, an optional waiting notice (<code>.warn</code>), and <strong>Turn off</strong>, which takes the focus on open; closing returns it to the button.'),
  ('Source','AssistantPrefs.tsx, AssistantIndicator.tsx, assistantInfo.ts, Toolbar.tsx')],
 [ex('Setup command with Copy (Preferences)',ASSIST_FIELD,'stack','on-panel'),
  ex('Toolbar indicator: idle and working',ASSIST_IND,'stack','on-panel'),
  ex('Indicator popover while an Auto adjustment is unfinished',ASSIST_MENU,'stack','on-panel')],
 'Show the assistant name as plain text and keep Turn off as the only action.','Add a second control row or render the name as markup.',seen='source (production)'))
def geo_radio(label, labels, selected=0):
    """SegmentedControl's default radiogroup semantics, as used by Map look and shape."""
    buttons = ''.join(
        f'<button type="button" role="radio" class="{"active" if i == selected else ""}" '
        f'aria-checked="{str(i == selected).lower()}" tabindex="{0 if i == selected else -1}" '
        f'data-value="{value}">{value}</button>'
        for i, value in enumerate(labels)
    )
    return f'<div class="segmented" role="radiogroup" aria-label="{label}">{buttons}</div>'


def geo_tabs():
    """MapPanel's Places/Geotag SegmentedControl with tab semantics."""
    return ('<div class="segmented" role="tablist" aria-label="Map mode">'
            '<button type="button" role="tab" id="geo-places-tab" class="" aria-selected="false" '
            'aria-controls="geo-places-panel" tabindex="-1" data-value="places">Places</button>'
            '<button type="button" role="tab" id="geo-geotag-tab" class="active" aria-selected="true" '
            'aria-controls="geo-geotag-panel" tabindex="0" data-value="geotag">Geotag</button></div>')


def geo_target(name, status, detail='', action='', tone=''):
    detail_html = f'<span class="geotag-target-detail">{detail}</span>' if detail else ''
    action_html = f'<button type="button" class="btn small">{action}</button>' if action else ''
    warn = ' warn' if tone == 'warn' else ''
    return (f'<li class="geotag-target"><span class="geotag-target-name">{name}</span>'
            f'<span class="geotag-target-status{warn}">{status}</span>{detail_html}{action_html}</li>')


def geo_draft(id, title, coordinates, count, targets, approximate=False):
    """One independent section inside the single Draft locations PanelCard."""
    approximate_html = ('<p class="geotag-hint">Approximate location '
                        '<button type="button" class="btn small">Refine</button></p>') if approximate else ''
    return (f'<section class="geotag-draft"><div class="geotag-draft-heading">'
            f'<button type="button" class="geotag-draft-main" data-geotag-draft-main>'
            f'<strong>{title}</strong><span dir="ltr">{coordinates}</span></button>'
            f'<span class="geotag-draft-count">{count}</span>'
            '<button type="button" class="btn small">Remove group</button></div>'
            + approximate_html
            + group_heading('Target photos', id + '-targets', True, count)
            + f'<div id="{id}-targets" class="collapse open"><div>'
            + '<ul class="geotag-targets" tabindex="0" role="region" aria-label="Target photos">'
            + targets + '</ul></div></div></section>')


def geo_saved_choices():
    """The bounded saved-place keyboard form; only one 24-choice page mounts."""
    return ('<div class="geotag-map-choices" role="group" aria-label="Places">'
            '<div class="geotag-map-pages">'
            '<button type="button" class="btn small" aria-label="Previous saved places" title="Previous saved places">'
            '<span aria-hidden="true">‹</span></button>'
            '<span aria-live="polite">Page 2 of 6</span>'
            '<button type="button" class="btn small" aria-label="Next saved places" title="Next saved places">'
            '<span aria-hidden="true">›</span></button></div>'
            '<button type="button" class="geotag-map-choice" data-geotag-map-choice="saved">Lagos · 6.524731°, 3.379241°</button>'
            '<button type="button" class="geotag-map-choice" data-geotag-map-choice="saved">Lagos · 6.524800°, 3.379300°</button>'
            '</div>')


def geo_panel():
    lagos = ''.join((
        geo_target('IMG_0241.RAW', 'Ready to apply'),
        geo_target('IMG_0242.RAW', 'Will replace existing location'),
        geo_target('IMG_0243.RAW', 'Failed', 'The location could not be written', 'Review', 'warn'),
    ))
    porto = ''.join((
        geo_target('IMG_0244.RAW', 'Already at this location'),
        geo_target('IMG_0245.RAW', 'Will replace existing location'),
        # The third row is outside this mounted window; its spacer preserves
        # the full scroll height while the count and actions still cover it.
        '<li aria-hidden="true" style="block-size:30px"></li>',
    ))
    drafts = ('<div class="panel geotag-drafts">'
              + panel_head('Draft locations', 'geo-drafts-body', True,
                           actions='<span class="geotag-draft-count">2</span>')
              + '<div id="geo-drafts-body" class="collapse open"><div>'
              + geo_draft('geo-lagos', 'Lagos', '6.524731, 3.379241', 3, lagos)
              + geo_draft('geo-porto', 'Porto', '41.149913, -8.610723', 3, porto, True)
              + '</div></div></div>')
    return ('<div class="map-panel geotag-catalog-panel">'
            + geo_tabs()
            + '<div id="geo-places-panel" role="tabpanel" aria-labelledby="geo-places-tab" hidden>'
            + '<p class="note-plain">Places retains place filtering, trip playback and video export.</p></div>'
            + '<div id="geo-geotag-panel" role="tabpanel" aria-labelledby="geo-geotag-tab">'
            + geo_saved_choices() + '<div class="geotag-panel">'
            + '<section class="geotag-summary"><strong>6 photos selected</strong>'
            + '<span>2 photos without a location · 3 photos already have a location · 1 ineligible photo</span>'
            + '<span class="geotag-ineligible">1 remote Immich photo</span>'
            + '<small>Exact selected versions only · 2 paired files not included</small></section>'
            + '<p class="geotag-hint" id="geo-drag-instructions">Click the map or drag photos onto it to stage a location. Nothing is written until you apply.</p>'
            + '<div class="geotag-form-actions"><button type="button" class="btn small" data-geotag-set-location>Set location</button>'
            + '<button type="button" class="btn small">Clear draft</button></div>'
            + drafts
            + '<label class="row check geotag-replace"><input type="checkbox" checked> <span>Replace existing locations</span></label>'
            + '<p class="geotag-hint warn">2 existing locations will be replaced. Review old and new values before applying.</p>'
            + '<p class="geotag-hint">2 staged photos are not in this view</p>'
            + '<div class="geotag-apply" tabindex="-1"><div class="geotag-apply-buttons">'
            + '<button type="button" class="btn primary">Apply to 3 photos · replaces 2 existing locations</button>'
            + '<button type="button" class="btn">Cancel</button>'
            + '</div></div></div></div></div>')


def geo_strip():
    photos = (
        ('IMG_0241.RAW', 'Lagos', 'Ready to apply', True, 'dusk', ''),
        ('IMG_0242.RAW', 'Lagos', 'Will replace existing location', True, '', ''),
        ('IMG_0243.RAW', 'Lagos', 'Failed', False, 'dusk', 'Failed'),
        ('IMG_0246.RAW', 'Porto', 'Remote Immich; local original required', False, '', 'Skip'),
    )
    buttons = ''.join(
        f'<button type="button" class="thumb geotag-strip-photo{" selected" if selected else ""}" '
        f'style="inset-inline-start:{index * 136}px" data-geotag-target="" data-strip-index="{index}" '
        f'aria-pressed="{str(selected).lower()}">'
        f'<span class="thumb-head"><span class="thumb-name">{name.rsplit(".", 1)[0]}</span><span class="thumb-type">{name.rsplit(".", 1)[1]}</span></span>'
        f'<span class="thumb-image" style="position:relative"><span class="pic{" b" if variant else ""}"></span>'
        + (f'<span class="geotag-strip-badge">{badge}</span>' if badge else '')
        + '</span><span class="thumb-foot"></span>'
        + (f'<span class="geotag-strip-place" dir="ltr">{place}</span>' if place else '')
        + (f'<span class="geotag-strip-status">{status}</span>' if status else '')
        + '</button>'
        for index, (name, place, status, selected, variant, badge) in enumerate(photos)
    )
    return ('<div class="geotag-target-strip" role="region" aria-label="Geotag target photos">'
            '<div class="geotag-target-strip-head"><strong>Target photos</strong><span>2 photos selected</span>'
            '<div class="geotag-target-strip-actions"><button type="button" class="btn small">Select all</button>'
            '<button type="button" class="btn small">Needs location</button></div></div>'
            '<div class="geotag-target-strip-list" tabindex="0" role="region" aria-label="Geotag target photos">'
            f'<div class="geotag-target-strip-spacer" style="inline-size:{len(photos) * 136}px">{buttons}</div>'
            '</div></div>')


def geo_map(*, drop=False, strip=False):
    """Schematic sample map; the drop and strip states use the production classes."""
    classes = 'map-stage geotag-map-demo'
    if drop:
        classes += ' map-drop-ready'
    if strip:
        classes += ' geotag-map-large'
    ready = ' data-drop-ready=""' if drop else ''
    hint = '<p class="map-drag-hint">Drop on the map to stage the location.</p>' if drop else ''
    return (f'<div class="{classes}"{ready}>'
            '<svg class="geotag-map-drawing" viewBox="0 0 640 280" preserveAspectRatio="none" aria-hidden="true">'
            '<path d="M-20 220C100 170 140 230 250 176S430 90 660 130M-20 70C120 130 220 20 350 70S520 190 660 150" '
            'fill="none" stroke="var(--graph-grid)" stroke-width="2" vector-effect="non-scaling-stroke"/>'
            '<path d="M80-20C120 70 60 150 130 300M510-20C460 80 560 170 500 300" '
            'fill="none" stroke="var(--graph-grid)" stroke-width="2" vector-effect="non-scaling-stroke"/>'
            '<g fill="var(--panel)" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke">'
            '<circle cx="150" cy="88" r="7"/><circle cx="472" cy="76" r="7"/><circle cx="530" cy="194" r="7"/></g>'
            '<circle cx="304" cy="148" r="8" fill="var(--card)" stroke="var(--accent)" stroke-width="2" '
            'stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/></svg>'
            + hint + (geo_strip() if strip else '') + '</div>')


C.append(comp('c-geotag','Organism','Map · Geotag panel and target strip',
 'Stage locations for exact selected photo versions, review grouped drafts, then apply, retry or undo metadata writes without leaving the Map.',
 [('Canonical anatomy','<code>MapPanel.tsx</code> uses <code>SegmentedControl</code> for Places/Geotag tabs (<code>role="tablist"</code>). <code>GeotagPanel.tsx</code> opens a labeled LTR coordinate dialog from <strong>Set location</strong> and uses shared buttons, a native replacement checkbox and canonical focus handling.'),
  ('Grouped drafts','One <code>PanelCard</code> titled Draft locations contains independent draft sections. Each section has a label/coordinate button, count, Remove group action and a counted <code>GroupHeading</code> over its measured, windowed per-target list. Only visible rows plus overscan mount; spacers preserve scroll height and every count and action still covers all rows. Outer cards keep window state while folded, offsets survive remounts, explicit resets start at zero, and Done focuses only a measured row inside the scrollport. Review and retained Undo lists use the same pattern. The panel intentionally shares the draft-card and target-list open states. Failed targets open an explicit Review dialog. Stale, unknown and conflicted targets offer Re-read metadata; Retry remains unavailable until a reviewed outcome exists.'),
  ('Apply and results','The sticky block-end area keeps progress, Stop, result counts, Apply/Retry, Cancel, Done and metadata Undo in wrapping shared-button rows. Retained Undo outcomes stay in their own card with per-target Review, Re-read metadata or Retry undo; the main Undo covers current pending targets only. Stale pending rows remain visible for Re-read with an unknown/stale status, never a false unchanged result; finished rows stay hidden.'),
  ('Saved-place choices','Actual photo coordinates are grouped within the shared tolerance and mounted 24 at a time. Names are looked up for each page’s own coordinates, not an aggregate trip stop. Duplicate names receive six-decimal coordinate suffixes; unnamed places use precise coordinates. Previous/Next buttons keep the complete set, including undated photos, keyboard reachable without mounting every place or looking up every name.'),
  ('Map drop state','Geotag photo dragging suspends map panning. Every visible pin glow, room, count and label layer keeps its target identity. Exact staging coordinates come from scene-owned photo, draft and stop records, never quantized rendered geometry. Clicks capture targets before asynchronous cluster reads, and a changed scene generation cannot commit late work. A valid point adds <code>.map-drop-ready</code>: a 3px inset <code>--accent</code> outline. <code>.map-drag-hint</code> is a pointer-transparent <code>--accent</code> plate with <code>--panel</code> text. Releasing outside the map cancels without changing the draft.'),
  ('Large-map target strip','Only the large Geotag map portals <code>.geotag-target-strip</code> over the map above the credit. Rectangle-based windowing mounts only visible cells and uses the shared thumbnail cache. Each cell is the filmstrip\'s tile (<code>PhotoTileFace</code>, PhotoTile.tsx) with read-only marks, the Geotag badge on the picture and the place and status below. Arrow/Home/End navigation mirrors RTL; outcome-first badges retain draft and Undo results, including an unknown/stale badge for stale pending Undo while current pending rows stay with the main action. Selection uses <code>aria-pressed</code>, the filmstrip\'s <code>.thumb.selected</code> and <code>--focus</code>.'),
  ('Tokens and RTL','Surfaces, copy, borders, status colors, type, spacing and radii all reuse existing theme/root tokens, including <code>--warn</code>, <code>--success</code> and <code>--error</code>; there are no Geotag-specific color tokens. Layout uses logical properties, and coordinate/place readouts stay <code>dir="ltr"</code>.'),
  ('Source','GeotagPanel.tsx, geotag.css, geotagModel.ts, geotagStore.ts, MapPanel.tsx, map.css, tripScene.ts, photoDrag.ts; canonical SegmentedControl.tsx, PanelCard.tsx and GroupHeading.tsx. Map artwork and thumbnails in these examples are schematic sample data.')],
 [ex('Production panel with saved-place paging and independent draft sections',geo_panel(),'stack','on-panel'),
  ex('Valid photo drag: production drop outline and hint on a schematic map',geo_map(drop=True),'stack','on-panel'),
  ex('Large Geotag map: windowed target strip with outcome badges and schematic artwork',geo_map(strip=True),'stack','on-panel')],
 'Stage exact selected versions in shared panel/group patterns, keep coordinates LTR, and preserve a form/button route for every map action.',
 'Write photos on drop, mount every saved place or a second Filmstrip visibility owner, or add Geotag-specific colors.',seen='source (production)'))


def check(label, checked=False):
    return f'<label class="row check"><input type="checkbox"{" checked" if checked else ""}> {label}</label>'

def panel(title, body):
    return f'<section class="panel-example"><h3>{title}</h3>{body}</section>'

def component(id, level, title, purpose, demo, label='Try the controls', seen='seen in audit captures'):
    if id in ('c-folder-tree','c-accordion'):
        return comp(id, level, title, purpose, [], [ex(label,demo,'stack','on-panel')],
                    'Use the separate Add folder action below the tree to add a root.', 'Use the row’s remove action to take it out of the list.',
                    seen='installed-app capture')
    if id == 'c-advanced':
        disabled = '<div class="advanced-search">' + module_order_tool(photo=False) + '</div>'
        return comp(id, level, title, purpose, [], [ex(label,demo,'stack','on-panel'),
                    ex('Module order with no photo open (source only)',disabled,dcls='on-panel')],
                    'Group modules under their adjustment panels.', 'Reorder from the stack.',
                    seen='stack seen · module cards from source')
    return comp(id, level, title, purpose, [], [ex(label,demo,'stack','on-panel')],
                'Keep labels with their controls.', 'Use selection color as the only state cue.', seen=seen)

def grid():
    cells = []
    for i in range(1,4):
        rating = ''.join(tool(f'{star} stars','star','data-toggle aria-pressed="false"') for star in range(1,6))
        cells.append(f'<div>{thumb(i,"active" if i==1 else "")}<div class="grid-rating">{rating}' + tool('Pick','⚐','data-toggle aria-pressed="false"') + '</div></div>')
    return '<div class="grid-example" data-thumbs>' + ''.join(cells) + '</div>'

MASK_ICONS = {
    'subject': '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" /> <circle cx="12" cy="9.5" r="2.3" fill="currentColor" /><path d="M7.8 17c.6-2.3 2.2-3.5 4.2-3.5s3.6 1.2 4.2 3.5" fill="currentColor" />',
    'sky': '<path d="M3.5 17.5h17" /><path d="M6 20.5h12" /> <path d="M7.5 13.5a3.2 3.2 0 0 1 .7-6.3 4.4 4.4 0 0 1 8.4 1.2 2.6 2.6 0 0 1-.1 5.1z" />',
    'people': '<circle cx="9" cy="8" r="2.6" /><path d="M3.8 19c.5-3.2 2.5-5 5.2-5s4.7 1.8 5.2 5" /> <circle cx="16.5" cy="8.8" r="2.1" /><path d="M15.6 13.2c.3 0 .6-.1.9-.1 2.2 0 3.9 1.5 4.3 4.4" />',
    'landscape': '<path d="M2.5 19.5l6-9 4 6 2.5-3.5 6.5 6.5z" /><circle cx="17" cy="6.5" r="2" />',
    'background': '<rect x="4" y="4" width="16" height="16" rx="2" fill="currentColor" fill-opacity="0.45" /> <circle cx="12" cy="10" r="2.6" fill="#181818" stroke="none" /> <path d="M7.5 18.5c.6-2.6 2.3-4 4.5-4s3.9 1.4 4.5 4z" fill="#181818" stroke="none" />',
    'brush': '<path d="M18.4 3.6a2 2 0 0 1 2.8 2.8L12 15.6 8.4 12z" /> <path d="M8.4 12c-2.3 0-3.9 1.6-3.9 3.9 0 1.6-.7 2.7-2 3.6 4.4.6 8.2-.4 9.5-3.9z" />',
    'gradient': '<defs><linearGradient id="mt-lg" x1="0%" y1="0%" x2="0%" y2="100%"> <stop offset="0" stop-color="currentColor" stop-opacity="0.9" /> <stop offset="1" stop-color="currentColor" stop-opacity="0" /></linearGradient></defs> <rect x="4" y="4" width="16" height="16" rx="2.5" fill="url(#mt-lg)" />',
    'ellipse': '<defs><radialGradient id="mt-rg"> <stop offset="0" stop-color="currentColor" stop-opacity="0.95" /> <stop offset="1" stop-color="currentColor" stop-opacity="0" /></radialGradient></defs> <circle cx="12" cy="12" r="8.5" fill="url(#mt-rg)" /><circle cx="12" cy="12" r="8.5" />',
    'color': '<path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.9 1.4-2l-.4-1a1.7 1.7 0 0 1 1.6-2.3H17a4 4 0 0 0 4-4c0-4.9-4-8.7-9-8.7z" /> <circle cx="7.5" cy="11" r="1.2" fill="currentColor" /><circle cx="10.5" cy="7" r="1.2" fill="currentColor" /> <circle cx="15.5" cy="7.5" r="1.2" fill="currentColor" />',
    'object': '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" /> <path d="M10 9.5l6.5 2.6-2.8 1.1-1.1 2.8z" fill="currentColor" />',
    'depth': '<path d="M3 17.5l5-3h13l-5 3z" /><path d="M5 12.5l4-2.4h10.5l-4 2.4z" opacity="0.75" /> <path d="M7 7.6l3-1.8h8l-3 1.8z" opacity="0.5" />',
    'parametric': '<path d="M3 8h18M3 16h18" /><path d="M7 5l2 3H5zM15 5l2 3h-4z" fill="currentColor" /> <path d="M5 19l2-3 2 3zM17 19l2-3 2 3z" />',
    'luminance': '<circle cx="12" cy="12" r="4" /> <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" />',
}

MASK_GROUPS = [
    ('AI',[('subject','Subject',''),('sky','Sky',''),('background','Background',''),('people','People',''),
           ('landscape','Landscape',''),('object','Select Object','')]),
    ('Shapes',[('brush','Brush','K'),('gradient','Linear Gradient','M'),('ellipse','Radial Gradient','⇧M')]),
    ('Ranges',[('color','Color Range','⇧J'),('luminance','Luminance Range','⇧Q'),('parametric','Parametric',''),('depth','Depth Range','')]),
]
LANDSCAPE = ('Sky','Water','Vegetation','Mountains','Natural Ground','Architecture','Artificial Ground')

def masks(id):
    rows = []
    for group, items in MASK_GROUPS:
        rows.append(f'<div class="tool-kind" role="presentation">{group}</div>')
        for key, label, hint in items:
            ai = ' ai' if group == 'AI' or key == 'depth' else ''
            icon = outline(MASK_ICONS[key].replace('mt-lg',f'{id}-lg').replace('mt-rg',f'{id}-rg'),1.7)
            key_label = hint.replace('⇧', '<span class="shift">⇧</span>')
            shortcut = f'<span class="key">{key_label}</span>' if hint else ''
            if key == 'landscape':
                rows.append(f'<button class="mask-option{ai}" role="menuitem" data-mask-landscape aria-expanded="false" '
                            f'aria-controls="{id}-landscape">{icon}<span>{label}</span><span class="more" aria-hidden="true"></span></button>')
                rows.append(f'<div id="{id}-landscape" role="group" aria-label="Landscape" hidden>' + ''.join(
                    f'<button class="mask-option ai sub-item" role="menuitem" data-mask-type="{name}">{name}</button>' for name in LANDSCAPE) + '</div>')
            else:
                rows.append(f'<button class="mask-option{ai}" role="menuitem" data-mask-type="{label}">{icon}<span>{label}</span>{shortcut}</button>')
    plus = outline('<path d="M12 6v12M6 12h12"/>',2.2)
    eye = outline('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/>'
                  '<circle cx="12" cy="12" r="3"/><path class="mask-eye-slash" d="m3 3 18 18"/>', 1.7)
    return ('<section class="panel adjust mask-panel"><div class="panel-title"><span class="panel-title-label">Masks</span>'
        '<button type="button" class="panel-action mask-eye" data-toggle aria-label="Show overlay" aria-pressed="false">'
        + eye + '</button></div><div class="mask-panel-body">'
        f'<div class="mask-picker"><button type="button" class="create-mask" data-menu="{id}" aria-haspopup="menu" aria-expanded="false" aria-controls="{id}">'
        f'<span class="plus">{plus}</span><span>Create New Mask</span></button>'
        f'<div class="context-menu mask-menu" id="{id}" role="menu" hidden>'
        + ''.join(rows) + '</div></div><div class="mask-list" data-mask-list></div>'
        '<div class="note-plain mask-empty">pick a kind of mask to start one</div></div></section>')

def people_card():
    """PeopleCard.tsx, FindFaces.tsx and PeopleName.tsx (PersonPicker): the Library People card, one person picker and
    the Preview tag People carries."""
    chip = lambda name, state, on=False: (f'<button type="button" class="kw-chip people-chip" data-state="{state}" aria-pressed="{str(on).lower()}">'
                                          f'<span class="people-chip-crop" aria-hidden="true"></span><span>{name}</span></button>')
    card = ('<section class="panel"><div class="panel-title open"><span class="panel-title-label">People</span>'
            '<span class="panel-title-count">3 faces</span>' + CH + '</div><div class="kw-body">'
            '<div class="kw-chips" role="list" aria-label="In this photo">' + chip('Ann', 'confirmed', True) + chip('Bob', 'suggested') + chip('Unnamed face', 'unassigned') + '</div>'
            '<div class="meta-grid"><span class="k">Show face boxes</span><input type="checkbox" class="switch" checked aria-label="Show face boxes"></div>'
            '<p class="note-plain" role="status">Up to date</p></div></section>')
    picker = ('<div class="ff-pick"><input class="ff-input" role="combobox" aria-expanded="true" aria-controls="pp-list" aria-autocomplete="list" '
              'aria-label="Add a person" placeholder="Add a person" value="b"><ul id="pp-list" role="listbox" aria-label="People">'
              '<li role="option" aria-selected="true"><span>Bob · on this computer</span><span class="ff-n">212</span></li>'
              '<li role="option" aria-selected="false"><span>Bob · Immich</span></li></ul></div>')
    tag = '<p>People <span class="plugin-pill preset" title="People is a preview: how it groups faces and its screens may still change.">Preview</span></p>'
    return card + '<h4>Person picker (Find, naming)</h4>' + picker + '<h4>Preview tag</h4>' + tag

def face_card():
    """FaceMaskCard.tsx: Face's parts, then its faces, then the button that makes the mask."""
    close = outline('<path d="M18 6 6 18M6 6l12 12"/>',2)
    step = lambda n,label: f'<div class="face-step"><span class="num" aria-hidden="true">{n}</span>{label}</div>'
    parts = ''.join(f'<button type="button" class="{"active" if on else ""}" data-toggle aria-pressed="{str(on).lower()}">{label}</button>'
                    for label,on in [('Whole face',False),('Facial skin',True),('Eyebrows',False),('Eyes',False),('Nose',False),
                                     ('Lips',True),('Inner mouth',False),('Ears',False),('Hair',False),('Neck',False)])
    return ('<section class="panel adjust"><div class="face-card subcard" role="group" aria-label="Face mask">'
        '<div class="panel-title"><span class="panel-title-label">Face mask</span>' + panel_action('Close',close) + '</div>'
        + step(1,'Parts') + f'<div class="segmented wrap small" role="group" aria-label="Parts">{parts}</div>'
        + step(2,'Faces') + segments(['All faces','Pick faces'],0,'aria-label="Faces"')
        + '<div class="note-plain">3 faces found</div><button type="button" class="btn small primary">Create mask</button></div></section>')

def range_slider(name,low,high,lo,hi):
    thumb=lambda side,at,text: f'<div class="range-thumb" role="slider" tabindex="0" aria-label="{side} {name}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="{at}" aria-valuetext="{text or "Any"}" style="inset-inline-start:{at}%"></div>'
    box=lambda side,text: f'<input class="field" type="text" aria-label="{side} {name}" placeholder="Any" value="{text}">'
    return (f'<div class="range-slider"><div class="range-track"><span class="range-fill" style="inset-inline-start:{low}%;inline-size:{high-low}%"></span>'
        + thumb('Minimum',low,lo) + thumb('Maximum',high,hi) + '</div><div class="range-boxes">' + box('Minimum',lo) + '<span>–</span>' + box('Maximum',hi) + '</div></div>'
        + '<button type="button" class="fe-exact" aria-expanded="false"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>Exact values</button>')

def find():
    return panel('Find','<div data-find><input type="search" class="field find-field" aria-label="Find photos" placeholder="File name, such as IMG_2043">'
        '<p class="note-plain">Search by filename or by what’s in the photo.</p>'
        + segments(['Smart','Filename'],1,'aria-label="Search mode"')
        + '<h4>Filters</h4><div class="menu-label">Photo</div>'
        + ''.join(pref_row(label,select(label,options)) for label,options in [
            ('Rating &amp; flags',['Any','Picked','Rejected','3 stars and up']),
            ('Edit status',['Any','Edited','Unedited']),('File type',['Any','TIFF','RAW','Video']),
            ('Image dimensions',['Any','Landscape','Portrait']),('Keywording',['Any','With keywords']),('Metadata text',['Any','Has text'])])
        + range_slider('Megapixels',20,75,'20','')
        + '<div class="menu-label">Camera</div>'+''.join(pref_row(x,select(x,['Any','Sample'])) for x in ('Camera','Camera body','Lens','Focal length'))
        + '<ul data-find-results><li>sample-01.tif</li><li>sample-02.tif</li><li>sample-03.tif</li></ul><output aria-live="polite">3 of 3</output>'
        + '<div class="sample-actions"><button class="btn small" data-find-reset>Reset</button>'
        + button('Save filter...','Filter saved for this example.')+'<output></output></div></div>')

def metadata():
    return panel('Metadata','<dl class="meta-example"><dt>File</dt><dd>sample-01.tif</dd><dt>Dimensions</dt><dd>5184 × 2916</dd>'
        '<dt>Exposure</dt><dd>1/20 s · f/16 · ISO 100</dd></dl>'
        '<label class="row">Title <input class="field v-meta" value="Mountain trail"></label>'
        '<label class="row">Description <input class="field v-meta"></label>'
        '<label class="row">Lens <input class="field v-meta" value="24 mm"></label>'
        '<div>'+button('Save','Metadata updated for this example.')+'<output></output></div>')

def zone():
    return panel('Zone System','<div data-zone><p>The Zone System works on black and white photos. Place each tone where you want it.</p>'
        '<button class="btn small" data-zone-convert>Convert to Black &amp; White</button>'
        '<div data-zone-controls hidden><div class="zone-steps" aria-label="Eleven grayscale zones">'+''.join(
            f'<span style="background:hsl(0 0% {i*10}%);color:{"#fff" if i<5 else "#111"}">{i}</span>' for i in range(11))
        + '</div>'+sl('Zone placement',0,10,5,5)+'</div></div>')

def step_link(target, label, classes):
    return f'<a class="{classes}" href="#{target}">{label}</a>'

def step(id, number, title, summary, body, back, onward, *, locked=False, done=False):
    state = (' step-locked' if locked else '') + (' step-done' if done else '')
    badges = (f'<span class="step-num" aria-hidden="true">{"✓" if done else number}</span>'
              f'<span class="step-description"><span class="step-title">{title}</span>')
    heading = step_link(id, badges + f'<span class="step-summary">{summary}</span></span><span aria-hidden="true">⌄</span>', 'step-heading')
    lock = (f'<div class="step-heading step-lock">{badges}<span class="step-summary">'
            'pick the film border first</span></span></div>' if locked else '')
    return (f'<li class="step{state}" id="{id}" tabindex="-1">{heading}{lock}'
            f'<div class="step-body">{body}<div class="step-actions">{back}{onward}</div></div></li>')

def film_negative():
    # Each specimen has a title, collapsed summary, and expanded body.
    profiles = (
        pref_row('Input profile', select('Input profile',['Embedded','Camera']))
        + pref_row('Working profile', select('Working profile',['Linear Rec. 2020','Linear Rec. 709']))
        + '<p>Choose profiles before picking the film border; a photo still on its defaults gets the profiles '
          'you chose last when it converts. After changing either profile, pick the border and photo area again.</p>'
    )
    border = ('<p>Pick the unexposed film border to convert the negative.</p>'
              '<label class="row check"><input type="checkbox" id="negative-border-picked" class="step-unlock"> Film border picked (demo)</label>'
              + check('Photo area set (demo)'))
    base = ''.join(pref_row(label, f'<input class="field" type="number" aria-label="{label}" step="0.01" value="{value}">')
                   for label, value in [('White Point','1.47'),('Black Point','0.12')])
    steps = [
        ('Profiles', 'Embedded · Linear Rec. 2020', profiles),
        ('Border &amp; Photo Area',
         '<span class="step-before-border">Color · Border not picked · Area not set</span>'
         '<span class="step-after-border">Color · Border picked · Photo area</span>', border),
        ('Film Base','White Point 1.47 · Black Point 0.12',base),
        ('Color','Neutral Shadows / Highlights',check('Neutral Shadows')+check('Neutral Highlights')),
        ('Tone','Exposure +0.15 · Contrast 4.9',
         sl('Exposure',-5,5,0.15,0,'ev',0.01)+pref_row('Contrast','<input class="field" type="number" aria-label="Contrast" step="0.1" value="4.9">')),
        ('Fine Color','Border Color, Shadow Tint, White Balance',
         sl('Border Color',0,100,50,50)+sl('Shadow Tint',-100,100,0,0)+sl('White Balance',-100,100,0,0)),
        ('Export Positive','Export to Library, Turn Off',
         '<div class="sample-actions">'+button('Export to Library','Positive preview ready.')
         + button('Turn Off','Conversion preview turned off.')+'<output></output></div>'),
    ]
    rows = []
    for i,(title,summary,body) in enumerate(steps,1):
        back = step_link(f'negative-step-{i-1}','Back','btn small step-back') if i > 1 else '<button class="btn small step-back" disabled>Back</button>'
        onward = step_link(f'negative-step-{i+1}','Next','btn small primary') if i < len(steps) else ''
        if i == 2:
            onward = step_link('negative-step-3','Next','btn small primary step-after-border') + step_link('negative-step-7','Next','btn small primary step-before-border')
        if i == len(steps):
            back = step_link('negative-step-6','Back','btn small step-back step-after-border') + step_link('negative-step-2','Back','btn small step-back step-before-border')
        rows.append(step(f'negative-step-{i}',i,title,summary,body,back,onward,locked=3 <= i <= 6,done=i==len(steps)))
    return (
        '<section class="panel-example negative-panel" aria-labelledby="negative-heading">'
        '<div class="panel-head"><h1 id="negative-heading">Negative</h1>'+panel_tools()
        + '</div><div class="histogram"><div class="negative-graph" role="img" aria-label="Empty histogram"></div>'
        '<div class="hist-meta"><span>ISO 100</span><span>71 mm</span><span>f/11</span><span>1/80 s</span></div></div>'
        '<section class="negative-card"><h3>Negative</h3><ol class="steps">'
        + ''.join(rows) + '</ol></section></section>'
    )

def tone_curve():
    return panel('Tone Curve','<div class="segmented small" role="tablist" aria-label="Curve type"><button role="tab" id="point-tab" aria-controls="tone-point" aria-selected="true">Point</button>'
        '<button role="tab" id="param-tab" aria-controls="tone-param" aria-selected="false">Parametric</button></div>'
        '<div id="tone-point" role="tabpanel" aria-labelledby="point-tab"><svg class="curve" data-curve data-points="[[0,0],[0.5,0.5],[1,1]]" data-readout="tone-value" aria-label="Point curve"></svg><output id="tone-value"></output></div>'
        '<div id="tone-param" role="tabpanel" aria-labelledby="param-tab" hidden>'
        + ''.join(sl(label,-100,100,0,0,'signed') for label in ('Highlights','Lights','Darks','Shadows'))+'</div>')

def color_balance_range_graph():
    return panel('Color balance rgb', '<h4>Luminance ranges</h4>'
        '<svg class="curve color-equalizer-curve" viewBox="0 0 256 122" role="img" aria-label="Luminance ranges">'
        '<defs><linearGradient id="color-balance-luma"><stop stop-color="black"/>'
        '<stop offset="1" stop-color="white"/></linearGradient></defs>'
        '<path class="grid" d="M0 28H256 M0 56H256 M0 84H256 M64 0V112 M128 0V112 M192 0V112"/>'
        '<g fill="none" stroke="var(--text)" stroke-width="2">'
        '<path opacity=".5" d="M0 2C96 2 102 104 256 110"/>'
        '<path opacity=".75" d="M0 112C64 112 70 52 112 52S170 112 256 112"/>'
        '<path d="M0 110C100 110 124 4 256 4"/></g>'
        '<rect y="116" width="256" height="6" fill="url(#color-balance-luma)"/></svg>'
        + sl('Shadows fall-off',0,300,100,100,'pct')
        + sl('Highlights fall-off',0,300,100,100,'pct')
        + sl('White fulcrum',-2,2,0,0,'EV',0.1)
        + '<button class="btn" type="button" disabled>Pick white point from image</button>'
        + pref_row('Mask preview', select('Mask preview', ('Off', 'Shadows', 'Midtones', 'Highlights'))))

def color_equalizer_curve():
    hue_axis = [0, 30, 55, 110, 180, 225, 267, 310, 360]
    stops = ''.join(f'<stop offset="{i / 8}" stop-color="hsl({h} 80% 52%)"/>' for i, h in enumerate(hue_axis))
    nodes = ''.join(f'<circle class="pt" cx="{max(4, min(252, i * 32))}" cy="{y}" r="4"/>'
                    for i, y in enumerate([68, 68, 45, 49, 69, 76, 68, 68, 68]))
    return panel('Color equalizer', '<svg class="curve color-equalizer-curve" viewBox="0 0 256 136" '
        'role="img" aria-label="Saturation curve with fixed color points">'
        '<defs><linearGradient id="color-equalizer-hue-axis">' + stops + '</linearGradient></defs>'
        '<path class="identity" d="M0 68H256"/>'
        '<rect x="45" y="5" width="36" height="126" fill="var(--text)" opacity="0.15"/>'
        '<line x1="62" x2="62" y1="5" y2="131" stroke="var(--text)" opacity="0.65"/>'
        '<path class="line" d="M0 68Q18 73 32 68T64 45T96 49T128 69T160 76T192 68T224 68T256 68"/>'
        + nodes + '<rect x="0" y="131" width="256" height="5" fill="url(#color-equalizer-hue-axis)"/></svg>'
        + sl('Node placement',-23,23,0,0,'deg',1)
        + '<button class="btn" type="button" disabled>Show hue from photo</button>'
        + '<h4>Options</h4>' + sl('White level',-2,2,1,1,'EV',0.1)
        + '<button class="btn" type="button" disabled>Pick white level from photo</button>'
        + '<label class="toggle"><span>Preview saturation weighting</span><input class="switch" type="checkbox"></label>'
        + '<label class="toggle"><span>Preview adjustment</span><input class="switch" type="checkbox"></label>')

def crop():
    return panel('Crop &amp; Geometry','<div data-crop><div class="edit-preview"><div class="photo-fake dusk"></div></div>'
        + pref_row('Aspect',select('Aspect',['Original','1:1','4:5','16:9'])+segments(['Landscape','Portrait'],attrs='aria-label="Orientation"'))
        + sl('Rotate',-45,45,0,0,'deg',0.1)+ pref_row('Grid',select('Grid',['Thirds','Fine','Golden ratio','Golden spiral','Diagonals','Triangles']))+ '<h4>Rotate &amp; Flip</h4><div class="sample-actions">'
        + ''.join(tool(label,glyph,f'data-crop-transform="{value}"') for label,glyph,value in [
            ('Rotate left','↶','-90'),('Rotate right','↷','90'),('Flip horizontally','↔','x'),('Flip vertically','↕','y')])
        + '<button class="btn small" data-crop-transform="reset">Reset</button>'
        + button('Cancel','Crop preview canceled.')+button('Done','Crop preview applied.')+'<output></output></div></div>')

GEN_OBJECT_ICON = outline('<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M10 9.5l6.5 2.6-2.8 1.1-1.1 2.8z" fill="currentColor"/>')
GEN_BRUSH_ICON = outline('<path d="M18.4 3.6a2 2 0 0 1 2.8 2.8L12 15.6 8.4 12z"/><path d="M8.4 12c-2.3 0-3.9 1.6-3.9 3.9 0 1.6-.7 2.7-2 3.6 4.4.6 8.2-.4 9.5-3.9z"/>')

def tool_label(icon, label):
    """A segmented option in HealPanel: a decorative icon beside its visible label."""
    return f'<span aria-hidden="true">{icon}</span> {label}'

def heal():
    spots = (segments(['Heal','Clone','Fill','Blur'],attrs='aria-label="Heal tool"')
        + sl('Size',0,100,3,10)+sl('Feather',0,100,50,50)+sl('Opacity',0,100,100,100)
        + '<p class="note-plain">Click a spot to heal it, or paint over a line.</p>'
        + '<div class="edit-preview heal-preview" data-heal-preview><button class="photo-fake dusk" aria-label="Place sample heal spot"></button></div>'
        + '<div class="sample-actions"><button class="btn small" data-clear-spots>Clear all</button></div>'
        + segments(['Always','Selected','Never'],attrs='aria-label="Show spots" data-heal-visibility')
        + pref_row('Show overlay',switch('Show overlay'))+pref_row('Visualize spots',switch('Visualize spots')))
    generative = ('<div class="sample-actions"><button type="button" class="btn small">Set up in Preferences</button></div>'
        + segments([tool_label(GEN_BRUSH_ICON,'Brush'),tool_label(GEN_OBJECT_ICON,'AI object')],1,attrs='aria-label="Generative remove"',variant='choice')
        + sl('Size',0,100,3,10)+sl('Feather',0,100,50,50)
        + '<p class="note-plain" role="status"><b>3 objects selected.</b> Click more objects to add them, or click a selected one to take it away.</p>'
        + '<button type="button" class="btn primary heal-go">Remove 3 objects</button>'
        + '<p class="note-plain" role="status"><b>Preview only, not saved yet.</b> Check the result on the photo.</p>'
        + '<button type="button" class="btn primary heal-go">Save enhanced copy</button>'
        + '<button type="button" class="btn heal-go">Back to selection</button>'
        + '<p class="note-plain heal-copy">Creates photo-enhanced.dng.<br>Your original is unchanged.</p>')
    return panel('Heal',accordion('heal-spots','Spots',spots,True)+accordion('heal-generative','Generative remove',generative,True))

def printing():
    return panel('Print','<div class="print-preview"><div class="photo-fake dusk"></div></div>'
        + accordion('print-proof','Soft Proofing',check('Soft proof')+check('Gamut warning'),True)
        + accordion('print-paper','Printer',pref_row('Printer',select('Printer',['Default printer','Save to PDF']))
          + pref_row('Paper',select('Paper',['Letter','A4']))+pref_row('Orientation',segments(['Auto','Portrait','Landscape'],attrs='aria-label="Paper orientation"')),True)
        + accordion('print-layout','Layout',segments(['Single Photo','Cells'],attrs='aria-label="Print layout"')+sl('Margin',0,50,12,12),True)
        + '<div>'+button('Print...','Print preview ready.')+'<output></output></div>')


HELP = ('<details class="help-example"><summary aria-label="About preview quality">?</summary><div class="help-popover">'
        '<strong>Preview quality</strong><p>Choose how much detail to render while you edit. A smaller preview can improve responsiveness.</p>'
        '<a href="#c-prefs">Performance settings</a></div></details>')

AUDIT_MOLECULES = [
    ('c-navigator','Navigator','Change the preview zoom. Localized zoom controls wrap instead of clipping.',
     navigator('nav-demo') + navigator('nav-demo-fr', ['Ajuster','Remplir','1:2','1:1','2:1'], 'Navigateur')),
    ('c-accordion','Accordion with actions','Fold the Folders card or refresh its listing.',folders('acc-folders')),
    ('c-folder-tree','Folder tree','Three levels follow the installed-app capture. APG tree keyboard support is recommended here; the app has no arrow-key tree navigation. Use the arrow keys, Home or End, type a folder name, and press Enter or Space to select. Delete removes a demo row.',folders('tree-demo')),
    ('c-mask-menu','Grouped mask menu','Open the picker and choose from AI, Shapes, or Ranges.',masks('mask-picker-demo')),
    ('c-grid-thumb','Grid thumbnail and rating row','Select a tile or mark it below its thumbnail.',grid()),
    ('c-help-popover','Help popover','Open a short explanation from Preferences.',HELP),
    ('c-pref-actions','Preferences controls','Open Advanced to see how additional settings align with the profile row.',
        '<div class="pref-reveal-demo">'+performance_prefs()+'</div>')
]

def cull_strip(total, done, current=None, label=True):
    segs = ''.join('<button class="cull-prog-seg%s%s" type="button" aria-label="Set %d%s"%s></button>' % (' done' if n <= done else '', ' current' if n == current else '', n, ', checked' if n <= done else '', ' aria-current="true"' if n == current else '') for n in range(1, total + 1))
    text = ('Set %d · ' % current if current else '') + '%d of %d sets checked' % (done, total)
    return '<div class="cull-prog" role="group" aria-label="%s"><div class="cull-prog-segs">%s</div>%s</div>' % (text, segs, '<span class="cull-prog-text">%s</span>' % text if label else '')

def cull_bar(stage):
    rows = [('All', 214, True, False), ('Keep', 131, False, False), ('Highlights', 18, False, False), ('Reject', 83, False, False), ('Blurry', 21, False, False), ('Duplicates', 58, False, False)]
    chips = ''.join('<span class="cull-chip-wrap"><button class="cull-chip%s%s" type="button" role="radio" aria-checked="%s"><span class="cull-name">%s</span><span class="cull-count">%s</span></button>%s</span>' % (' on' if on else '', ' has-menu' if menu else '', 'true' if on else 'false', name, count, '<button class="cull-chip-more" type="button" aria-label="Reject reasons"><span class="caret" aria-hidden="true"></span></button>' if menu else '') for name, count, on, menu in rows)
    states = {
        'start': ('13 sets · 6 blurry · 83 to reject', '', '<button class="btn primary" type="button" title="Look-alike photos are grouped into sets, with a Best frame picked in each. Check each set, then Apply. Nothing changes on your photos until you Apply.">Start review</button><button class="btn" type="button">Apply…</button>', cull_strip(13, 0, label=False)),
        'progress': ('5 of 13 checked', '', '<button class="btn primary" type="button">Resume</button><button class="btn" type="button">Apply…</button>', cull_strip(13, 5, label=False)),
        'applied': ('Auto Cull applied<span class="sep"> · </span>83 rejected', '', '<button class="btn primary" type="button">Done</button><button class="btn" type="button">Undo</button>', ''),
    }
    title, sub, buttons, strip = states[stage]
    warn = '<button class="tool cull-bar-warn" type="button" aria-label="Photos without a capture time were compared by how they look only: 86." title="Photos without a capture time were compared by how they look only: 86.">!</button>' if stage == 'start' else ''
    return ('<section class="cull-bar" aria-label="Culling review"><div class="cull-bar-main"><svg class="cull-bar-icon" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2.5" y="4" width="6" height="12" rx="1.5"/><rect x="11.5" y="4" width="6" height="12" rx="1.5"/><path d="M13 10l1.5 1.5L17 8.5"/></svg>'
        '<span class="cull-bar-title">' + title + '</span>' + warn + ('<span class="cull-bar-sub">' + sub + '</span>' if sub else '')
        + '<div class="cull-chips" role="radiogroup" aria-label="Show">' + chips + '</div>'
        '<div class="cull-bar-actions">' + strip + buttons + '<button class="tool" type="button" aria-label="More">⋯</button><button class="tool" type="button" aria-label="Close review">×</button></div></div></section>')

AUDIT_ORGANISMS = [
    ('c-find','Find drawer','Search filenames and refine a photo query.',find()),
    ('c-cull-bar','Auto Cull review bar','The bar over the grid while an Auto Cull is under review: one count line, the Show chips, the set strip and one next action. Three stages are shown: before the review, part way, and after Apply, where the title carries the reject count (the full result is its tooltip). Blurry and Duplicates are chips after Reject; Closed eyes, when the run checked eyes, opens from an arrow on the Reject chip; More and Close open small menus.',cull_bar('start')+cull_bar('progress')+cull_bar('applied')),
    ('c-cull-left','Unfinished culls list','The top of the Culling card: culls not applied yet, the open folder\'s first. It folds to its heading and the open folder\'s cull. The folder tree marks the same folders with a ring.',
        '<div class="cull-left"><h3 class="group-heading"><button type="button" aria-expanded="true"><svg class="chevron open" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 15 6-6 6 6"></path></svg><span class="group-heading-label">Unfinished culls</span><span class="count">3</span></button></h3><ul>'
        +''.join('<li class="cull-left-row' + cls + '"' + (' aria-current="true"' if 'current' in cls else '') + '><div><div class="name">' + name + '</div><div class="state">' + state + '</div>'
            + ('<div class="bar" aria-hidden="true"><i style="width:' + str(share) + '%"></i></div>' if share else '') + '</div><button class="tool' + (' primary' if 'current' in cls else '') + '" type="button" title="' + action + '" aria-label="' + action + ' · ' + name + '"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l12-7.5z"></path></svg></button><button class="tool" type="button" title="Discard cull…" aria-label="Discard cull… · ' + name + '"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"></path></svg></button></li>'
            for cls, name, state, share, action in [(' current', 'Iceland day 2', '34 of 41 sets · yesterday', 83, 'Resume'), (' ready', 'Smith wedding', 'Reviewed, not applied · Dec 3', 100, 'Finish'), ('', 'Street market', 'Not started · Nov 21', 0, 'Review')])
        +'</ul></div><p>Folder tree rings: <span class="cull-ring" style="--p:40" role="img" aria-label="Unfinished cull: 2 of 5 sets"></span> <span class="cull-ring ready" role="img" aria-label="Unfinished cull: Reviewed, not applied"></span></p>'),
    ('c-culling','Culling drawer','Choose a preset and use Run Auto Cull, or open Compare in Culling Preview for per-photo decisions and Reviewed at the bottom right.',accordion('cull-demo','Culling',
        '<h4>Preset</h4>'+segments(['Quick cull'], attrs='aria-label="Default preset"')+segments(['General', 'Portrait', 'Wildlife', 'Landscape'], attrs='aria-label="Shoot types"')
        +'<p><label>Subject focus <select aria-describedby="demo-cull-model"><option>Whole photo</option><option disabled>Check likely blur</option><option disabled>Check every photo</option></select></label></p>'
        +'<p id="demo-cull-model">Install Faces or Select Subject to enable subject focus. <button class="btn" type="button">Set up</button></p>'
        +'<p><button class="btn primary" type="button">Run Auto Cull</button></p>'
        +'<h4>By set</h4><h3 class="cg-section-demo"><button type="button" aria-expanded="true"><span aria-hidden="true">⌄</span>To review <small>2 sets of look-alikes · 5 blurry</small></button></h3><div class="cull-card-grid"><button class="cull-set-card" type="button"><div class="photo-fake dusk"></div><span>Set 7 · 1 keep · 3 rejects</span></button><button class="cull-set-card active" type="button"><div class="photo-fake dusk"></div><span>Set 8 · 2 keeps · 4 rejects</span></button></div><div class="cull-inline-drawer"><div class="cull-inline-head"><strong>Set 8</strong><span>Quality · Time</span><button type="button">Show rejects</button><button type="button">Compare</button><button type="button">Reviewed, next</button></div>'+grid()+'</div>'
        +'<h3 class="cg-section-demo"><button type="button" aria-expanded="false"><span aria-hidden="true">›</span>Reviewed <small>6 sets of look-alikes</small></button></h3><h3 class="cg-section-demo"><button type="button" aria-expanded="false"><span aria-hidden="true">›</span>No look-alikes <small>180 kept</small></button></h3>'
        +'<details class="cull-compare-demo"><summary>Culling Preview <kbd>F</kbd></summary><div class="lbc-header"><div class="lbc-header-info"><span>Set 8 · 2/4</span><bdi class="lbc-header-name">IMG_1281.RAW</bdi></div><div class="culling-actions"><div class="lbc-splits"><span class="lbc-splits-label">Splits</span><input type="range" min="1" max="6" step="1" value="2" aria-label="Splits" aria-valuetext="2 photos (Compare)" /><span class="lbc-splits-count" aria-hidden="true">2</span></div><button class="tool" type="button" aria-pressed="false" aria-label="Auto advance" title="Auto advance">'+outline('<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/>')+'</button><button class="tool" type="button" aria-label="Show why Auto Cull decided this" title="Show why Auto Cull decided this">'+outline('<circle cx="12" cy="12" r="10"/><path d="M9 9a3 3 0 1 1 5 2c-1 .7-2 1.3-2 3m0 3h.01"/>')+'</button><button class="tool" type="button" aria-pressed="false" aria-label="Full screen" title="Full screen">'+outline('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>')+'</button></div></div><div class="lbc-panes"><figure class="lbc-pane"><div class="lbc-pane-head"><select class="lbc-name culling-stack-file" aria-label="Stack file for IMG_1280.RAW"><option>IMG_1280.RAW</option><option>IMG_1280.JPG</option><option>IMG_1280_raw-denoise.dng</option></select><span class="lbc-meta">Crispness 85</span></div><div class="photo-fake dusk"></div><div class="lbc-pane-controls"><button class="btn keep" type="button" aria-pressed="false">Keep</button><button class="btn reject" type="button" aria-pressed="false">Reject</button><button class="btn best" type="button" aria-pressed="true">Make best</button></div></figure><figure class="lbc-pane active" aria-current="true"><div class="lbc-pane-head"><bdi class="lbc-name">IMG_1281.RAW</bdi><span class="lbc-meta">Crispness 59</span></div><div class="photo-fake dusk"></div><div class="lbc-pane-controls"><button class="btn keep" type="button" aria-pressed="false">Keep</button><button class="btn reject" type="button" aria-pressed="true">Reject</button><button class="btn best" type="button" aria-pressed="false">Make best</button></div></figure></div><div class="lbc-actions"><div class="lbc-nav"><button class="culling-set-button" type="button">← Previous</button></div><input type="range" aria-label="Zoom" /><div class="lbc-review">'+cull_strip(27, 21, 8)+'<button class="culling-set-button" type="button">Reviewed →</button></div></div></details>',True)),
    ('c-metadata','Metadata panel','Read file details and edit descriptive fields.',metadata()),
    ('c-history','History list','Choose a numbered edit. The current step is highlighted and newer, undone edits are dimmed. Snapshots sit above the steps in a folding group: a click compares one with the edit, its ⋯ menu restores, renames or deletes it, and the header camera takes one (from production code).',history('history-demo')),
    ('c-people-card','People card, person picker and Preview tag','The open photo\'s faces as chips with their pictures, the switch for the face boxes and one status line. One person picker serves naming and Find\'s People row, which lists this computer\'s people and Immich\'s with their source when both are searched. People carries a Preview tag in its view and in Preferences (from production code).',people_card()),
    ('c-face-card','Face mask card','Opens from Face in the mask picker. Choose the parts, then the faces, then create the mask. One face in the photo leaves out the choice of faces (from production code).',face_card()),
    ('c-masks','Masks panel and grouped picker','Choose a mask from AI, Shapes, or Ranges.',masks('mask-menu')),
    ('c-zone','Zone System','Convert the preview to black and white, then adjust zone placement.',zone()),
    ('c-film','Film Simulation and Film Negative','The Film Simulation loading state and Film Negative workflow were captured. Sample values and border selection in the Negative demo are inferred.',
        panel('Film Simulation','<p role="status">Reading the film data...</p><details><summary>Film Simulation controls (inferred)</summary>'
            + pref_row('Film stock',select('Film stock',['Neutral','Color negative']))+sl('Strength',0,100,100,100)+'</details>')+film_negative()),
    ('c-crop','Crop &amp; Geometry','Change aspect and rotation or flip the preview.',crop()),
    ('c-heal','Heal','Place and clear spots on the preview. Spots and Generative remove fold on their own and are remembered. Generative remove gathers brush strokes and AI objects in one selection. One full-width primary button is always the next step: remove the selection, then save the enhanced copy. The example shows both stages together. Set up in Preferences appears only while LaMa is missing and opens its model card.',heal()),
    ('c-print','Print','Set page layout, paper and soft proofing.',printing()),
    ('c-tone-curve','Tone Curve','Switch between Point and Parametric.',tone_curve()),
    ('c-agx-curve','AgX tone mapping curve','See the displayed tone mapping curve and choose exposure or primaries settings.',
        panel('AgX','<svg class="curve agx-curve" viewBox="0 0 256 132" role="img" aria-label="Tone mapping curve">'
            '<path class="grid" d="M32 116L256 4 M88 4V116 M144 4V116 M200 4V116 M32 4H256 M32 40H256 M32 82H256 M32 104H256"/>'
            '<path fill="none" stroke="var(--text)" stroke-width="2" d="M32 116 C95 116 166 12 256 4"/>'
            '<g fill="var(--text)" font-size="9"><circle cx="144" cy="60" r="3"/><text x="28" y="7" text-anchor="end">100%</text><text x="28" y="43" text-anchor="end">36%</text><text x="28" y="85" text-anchor="end">9%</text><text x="28" y="107" text-anchor="end">1%</text></g>'
            '<text x="32" y="129" font-size="10" fill="var(--text)">-8 EV</text><text x="256" y="129" text-anchor="end" font-size="10" fill="var(--text)">4 EV</text></svg>'
            '<button class="btn" type="button">Read exposure</button>'
            + pref_row('Reset primaries',select('Reset primaries',('Reset primaries','Blender-like','Smooth','Unmodified')))
            + '<button class="btn" type="button">Set from above</button>')),
    ('c-filmic-curve','Filmic rgb tone mapping curve','See the contrast curve and pick scene levels from areas of the photo.',
        panel('Filmic rgb',pref_row('Tone mapping curve',select('Tone mapping curve',('Look only','Look + mapping (lin)','Look + mapping (log)','Dynamic range mapping')))+'<svg class="curve agx-curve" viewBox="0 0 256 132" role="img" aria-label="Tone mapping curve">'
            '<path class="grid" d="M32 116L252 4 M87 4V116 M142 4V116 M197 4V116 M32 32H252 M32 60H252 M32 88H252"/>'
            '<path fill="none" stroke="var(--text)" stroke-width="2" d="M32 116 C98 116 203 4 252 4"/>'
            '<g fill="var(--text)"><circle cx="96" cy="91" r="3"/><circle cx="179" cy="43" r="4" fill="var(--warn)"/><circle cx="188" cy="22" r="3"/></g>'
            '<g fill="var(--text)" font-size="8" text-anchor="end"><text x="28" y="10">100%</text><text x="28" y="46">18%</text><text x="28" y="119">0%</text></g><g fill="var(--text)" font-size="9" text-anchor="middle"><text x="32" y="129">-8 EV</text><text x="179" y="129">0 EV</text><text x="232" y="129">4 EV</text></g></svg>'
            + '<label><input type="checkbox" checked> Toggle axis labels and values display</label>'
            + '<button class="btn" type="button">Pick the white point</button>'
            + '<button class="btn" type="button">Pick the black point</button>'
            + '<button class="btn" type="button">Auto tune levels</button>')),
    ('c-profiled-denoise','Denoise (profiled)','Choose the automatic ISO profile or a measured camera profile.',
        panel('Denoise (profiled)',pref_row('Profile',select('Profile',('Interpolated ISO 300','Canon EOS 1000D ISO 200','Canon EOS 1000D ISO 400'))))),
    ('c-color-balance-ranges','Color balance rgb luminance ranges','See how shadows, midtones and highlights overlap and select a mask to preview.',color_balance_range_graph()),
    ('c-color-equalizer-curve','Color equalizer curve','Move the fixed color points vertically. The shaded range shows hues sampled from the photo.',color_equalizer_curve()),
    ('c-collections','Collections empty state','Show where a saved Find filter appears.',
        accordion('collections-demo','Collections','Save a filter from Find to see it here.',True)),
    ('c-advanced','Advanced module stack','The ten group cards, search row, Module order tool, and empty group are seen in capture 56. Module cards, Add module, and search results are source only. The keyboard-operable folds are recommended. Use the Module Order dialog to reorder the pipe.',advanced()),
]
PATTERN_EXAMPLES = [
    ('White Balance picker pointer','<div style="position:relative;min-height:72px;border-radius:6px;background:var(--graph-bg)"><div class="wb-pointer" style="transform:translate(96px,36px)"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 9-8.4 8.4a2 2 0 0 0-.6 1.4V21h2.2a2 2 0 0 0 1.4-.6L15 12"/><path d="m18 9 1.4-1.4a2.1 2.1 0 1 0-3-3L15 6"/><path d="m9 6 9 9"/></svg><span>≈ 5,500 K</span></div></div>'),
    ('Viewer error strip','<div class="viewer-error" role="status"><strong>Preview unavailable</strong><span>Immage couldn’t open this photo.</span></div>'),
    ('Thumbnail loading progress','<div class="thumb-progress"><label for="loading-thumbs">Loading thumbnails · 12 of 30</label><progress id="loading-thumbs" value="12" max="30">40%</progress></div>'),
    ('Tour spotlight and callouts','<p>Follow the <a href="#c-banner">seven-step tour</a>. Steps 4 and 6 show handwritten callouts and arrows.</p>'),
    ('Native file picker','<p>The operating system supplies the native file picker. It is outside the scope of the browser examples.</p>'),
]

def dialog(id, title, action, body, *, width='', footer='', head=''):
    size = f' style="--dialog-width:var(--modal-w-{width})"' if width else ''
    return (
        f'<div class="sample-dialog"><button class="btn" data-dialog="{id}">Open {title}</button><output></output>'
        f'<div class="modal-backdrop sample-backdrop" id="{id}" hidden><div class="modal" role="dialog" aria-modal="true" aria-labelledby="{id}-title"{size}>'
        f'<div class="modal-head"><h2 id="{id}-title">{title}</h2>{head}</div><div class="modal-body">{body}</div>'
        '<div class="modal-foot">'
        + (f'<div class="modal-foot-left">{footer}</div>' if footer else '')
        + f'<button class="btn" data-close="cancel" data-autofocus>Cancel</button><button class="btn primary" data-close="preview">{action}</button>'
        '</div></div></div></div>'
    )

def field(label, value='', kind='text'):
    return f'<label class="row"><span class="k">{label}</span><input type="{kind}" class="field" value="{value}"></label>'

def preview(label):
    return f'<div class="dialog-preview"><span class="spinner" aria-hidden="true"></span><span>{label}</span></div>'

def export_dialog():
    presets = ('Full Size JPEG','Web 2048','Frame with EXIF','Fixed Ratio 4:5')
    destination = (
        segments(['Folder','Immich album'],attrs='aria-label="Save to" data-export-destination')
        + '<div data-export-folder>'+field('Folder','Exports')+check('Inside a new folder')+'</div>'
        + '<div data-export-album hidden>'+field('Album','Portfolio')+'</div>'
        + pref_row('If a file exists',select('If a file exists',['Ask me','Overwrite','Skip']))
        + check('Show in file manager when done')
    )
    body = (
        '<div class="export-example"><div class="export-presets"><h3>Built-in presets</h3>'
        + ''.join(f'<button class="folder" data-export-preset="{i}">{name}</button>' for i,name in enumerate(presets))
        + '<h3>My presets</h3><p>Save the current settings as a preset.</p></div>'
        + '<div class="export-options">'+accordion('ex-destination','Destination',destination,True)
        + accordion('ex-name','File Name',field('File name','sample-01'))
        + accordion('ex-format','Format &amp; Size',pref_row('Format',select('Format',['JPEG','TIFF','PNG']))+field('Long edge','2048','number')+sl('Quality',1,100,90,90))
        + accordion('ex-frame','Frame &amp; Captions',check('Add a frame')+field('Caption'))
        + accordion('ex-keywords','Keywords',field('Keywords'))
        + accordion('ex-metadata','Metadata',check('Include metadata',True)+check('Remove serial numbers',True))
        + '</div>'+preview('Rendering preview…')+'</div>'
    )
    return dialog('audit-export','Export','Export photo',body,width='export',
                  footer=segments(['Current image','All shown (3)'],attrs='aria-label="Export scope"'))

def copy_settings():
    labels = ('Profile','Treatment','White Balance','Tone','Presence','Tone Curve','HSL / Color','B&W Mix','Color Grading',
              'Profiled Denoise','Capture Sharpening','Sharpening','Lens Corrections','Transform','Post-Crop Vignetting',
              'Grain','Crop','Negative','Film Simulation','Look','Advanced modules','Masks')
    return dialog('audit-copy','Copy Settings','Copy',
        '<div class="dialog-checks">'+''.join('<div>'+check(label,i<16 or label=='Advanced modules')
            # the photo's own Advanced modules, one that cannot be copied greyed
            + ('<div class="dialog-check-sub">'+check('Lowpass',True)+check('Exposure 1',True)
               + '<label class="row check"><input type="checkbox" disabled> Highpass (not copied: drawn mask)</label></div>'
               if label=='Advanced modules' else '')+'</div>' for i,label in enumerate(labels))+'</div>',
        head='<div class="sample-actions"><button class="btn small" data-check-dialog="all">Check All</button>'
             '<button class="btn small" data-check-dialog="none">Check None</button></div>')

def keyboard_shortcuts():
    groups = [
        ('Library',[('Pick','P'),('Reject','X'),('Culling Preview','F'),('Keywords','K')]),
        ('Editing',[('Crop','R'),('Undo','⌘ Z'),('Redo','⇧ ⌘ Z')]),
        ('Viewer',[('Fit','0'),('Actual size','1')])
    ]
    items = ''.join(f'<section><h3>{title}</h3>'+''.join(f'<div class="shortcut-row"><span>{label}</span><kbd>{key}</kbd></div>' for label,key in rows)+'</section>' for title,rows in groups)
    return dialog('audit-shortcuts','Keyboard Shortcuts','Done',
                  '<input class="field find-field" type="search" aria-label="Search shortcuts" placeholder="Search shortcuts" data-shortcut-search>'+items,width='shortcuts')

def support():
    names = ('system.json','preferences.json','engine.log')
    tabs = ''.join(f'<button role="tab" aria-selected="{str(i==0).lower()}" aria-controls="support-{i}">{name}</button>' for i,name in enumerate(names))
    excerpts = ('{&quot;version&quot;: &quot;0.49.1&quot;, &quot;renderer&quot;: &quot;sample&quot;}',
                '{&quot;editingMode&quot;: &quot;simple&quot;}', 'Engine ready.')
    panes = ''.join(f'<pre class="bundle-preview" id="support-{i}" role="tabpanel"{" hidden" if i else ""}>{excerpt}</pre>' for i,excerpt in enumerate(excerpts))
    return dialog('audit-support','Create Support Bundle','Save...',
        '<p>Review the diagnostic files before saving. Personal details are replaced in this preview.</p>'
        + f'<div class="segmented small" role="tablist" aria-label="Diagnostic files">{tabs}</div>'+panes,
        width='wide',footer=button('Add UI benchmark report...','Sample report added.')+'<output></output>')

def order():
    names = ('Raw preparation','White Balance','Exposure','Tone Curve','Color Balance RGB','Output Color Profile')
    return dialog('audit-order',module_text('dialogs.moduleOrder.title'),'Apply',
        '<p>Adjust the order in which modules process the photo.</p><ol class="order-demo">'
        + ''.join(f'<li class="shortcut-row"><span>{name}</span>'
            + ('<span>Locked</span>' if i in (0,5) else f'<div class="sample-actions"><button class="btn small" data-order="up" aria-label="Move {name} up">↑</button>'
               f'<button class="btn small" data-order="down" aria-label="Move {name} down">↓</button></div>')+'</li>' for i,name in enumerate(names))
        + '</ol>',width='order')

AUDIT_DIALOGS = [
    ('Export',export_dialog()),
    ('Copy Settings',copy_settings()),
    ('Keyboard Shortcuts',keyboard_shortcuts()),
    ('Support Bundle',support()),
    ('Backup',dialog('audit-backup','Back Up','Back Up...',
        '<p>Choose what to save in the backup file.</p>'
        + ''.join(f'<div class="shortcut-row">{check(label,True)}<span>{size}</span></div>' for label,size in [
            ('Preferences &amp; library','3 KB'),('Edit In plugins','2 B'),('Keywords &amp; darktable data','2.4 MB')]),width='backup')),
    ('Rename',dialog('audit-rename','Rename Photo','Rename',field('Name','sample-01')+
        check('Keep extension',True)+pref_row('If name exists',select('If name exists',['Ask me','Skip'])),width='rename')),
    ('Capture Time',dialog('audit-time','Adjust Capture Time','Apply','<p>Adjust capture time for the selected photo.</p>'
        + segments(['Set date and time','Shift by offset'],attrs='aria-label="Adjustment method" data-time-mode')
        + '<div data-time-date>'+field('Capture time','2026-02-14T18:12','datetime-local')+'</div>'
        + '<div data-time-offset hidden>'+field('Offset hours','0','number')+field('Offset minutes','0','number')+'</div>')),
    ('HDR',dialog('audit-hdr','HDR Merge','Merge','<p>Merge the selected RAW photos into a single HDR image.</p>'
        +check('Align images',True)+check('Create a new DNG beside the source photos',True),width='hdr')),
    ('Panorama',dialog('audit-panorama','Panorama Merge','Merge',preview('Preparing preview…')+'<h3>Projection</h3>'
        + segments(['Auto','Spherical','Cylindrical','Perspective'],attrs='aria-label="Projection"')
        + check('Auto Crop',True)+'<p>Creates an editable DNG beside the first photo. The source photos are kept.</p>',
        width='panorama',footer='<span role="status">Preparing preview…</span>',head='<span>5 photos selected</span>')),
    ('Module Order',order()),
    ('Performance tuner',dialog('audit-tuner','Performance tuner','Find best preview','<h3>1. Prepare</h3>'
        '<p>Load a representative RAW with your usual edits.</p><h3>2. Set targets</h3>'
        + '<div class="tuner-targets"><label>Frame rate '
        + select('Frame rate',['15 FPS','30 FPS','60 FPS'],'v-stepper',1)
        + '</label><label>Maximum latency '
        + select('Maximum latency',['50 ms','80 ms','100 ms','200 ms'],'v-stepper',1)+'</label></div>'
        + '<details><summary>Advanced comparisons</summary>'+check('Include draft previews',True)+'</details>'
        + '<details><summary>Measurements and reports</summary><p>Run the tuner to compare preview settings.</p></details>',width='tuner')),
    ('Denoise',dialog('audit-denoise','AI Denoise','Denoise','<div class="denoise-example">'+preview('Previewing…')
        + '<div><p>Drag on the photo to preview another area.</p>'+sl('Amount',0,100,100,100)+sl('Color noise',0,100,50,0)
        + '<details><summary>More controls</summary>'+sl('Detail',0,100,0,0)+sl('Masking',0,100,25,0)+'</details>'
        + '<p>Denoise one RAW photo and save a new DNG beside it.</p></div></div>',width='wide')),
    ('Film Negative warning',dialog('audit-negative','Film Negative','Continue','<p>Convert this photo from a film negative to a positive? '
        'Immage will set up the profiles and tools for negative conversion.</p>'+check('Don’t show this confirmation again'))),
]

P='''<section id="patterns"><h2 class="ds-h2" id="patterns-title">Patterns</h2><p class="lead">Recurring compositions. Each uses the components above.</p>
<div class="ds-table-scroll" role="region" aria-labelledby="patterns-title" tabindex="0"><table class="ds-table"><tr><th>Pattern</th><th>How Immage does it</th><th>Principle</th></tr>
<tr><td>Expand/collapse</td><td>Panel titles and folds toggle a Collapse body (0.22s); ⌥-click opens one alone. Demo: <a href="#c-panel">Panels</a>.</td><td>Progressive disclosure</td></tr>
<tr><td>Reset to default</td><td>Double-click a slider label or track; module reset icon; panel "reset all" (⌘Z undoes). No keyboard path today.</td><td>User control and freedom</td></tr>
<tr><td>Confirm / cancel</td><td>Dialog, Cancel then verb button; destructive dialogs focus Cancel; optional "Don’t show this confirmation again".</td><td>Error prevention</td></tr>
<tr><td>Empty states</td><td>Short sentence with the next step: "No plugins yet." · "No saved filters yet. Set up a search, then choose Save current filter."</td><td>Recognition over recall</td></tr>
<tr><td>Loading</td><td>Spinner in the viewer corner; pulsing thumbnail placeholder; progress bars; status "PhotoCraft: rendering".</td><td>Visibility of system status</td></tr>
<tr><td>Errors</td><td>Status line "area: message" and saying nothing changed ("Nothing was exported.").</td><td>Help users recover</td></tr>
<tr><td>Keyboard shortcuts</td><td>Single keys (X reject, K keywords, R crop), ⌘ combos; listed in Keyboard Shortcuts dialog grouped by area.</td><td>Flexibility and efficiency</td></tr>
<tr><td>Edit In handoff</td><td>Right-click › Edit In › PhotoCraft. A single RAW offers the layers action. A single TIFF offers adjusted copy, byte copy, and original. Preferences › Plugins has the Raster Editor preset and Default action. Several photos offer one layered document. The chooser opens if the default is unavailable, Option is held, or the render would produce a .psb. The Helicon Focus card adds a Focus Stacker preset with a saved default, background Auto DNG, and the TIFF staging destination. The chooser opens when Option is held or the default is unavailable. Beside-source TIFF staging checks every source folder. Macro Studio uses the Focus Stacker preset card with Name, Application, Look, and a single-row Default action for Ask every time, RAWs, and 16-bit TIFFs. Immage always writes these TIFFs beside the source photos. The chooser stays open if the launch is refused. A read-only destination shows a recovery banner and a read-only volume chip. DxO PureRAW sends original RAWs by default. Hold Option for Process Original RAW and Process a RAW Copy. Both check the results destination. RAW copies also require write access beside the source. All four preset cards have a collapsed Choose what the chooser offers disclosure. Hidden modes are absent from Default action and the chooser. Edited presets show Customized and Reset to preset. Every program card has a Default action select and a Preview Edit In link. The submenu shows each program’s action or asks hint, or the reason it is disabled. An ellipsis marks entries that open the chooser. Raster cards set the copy format and layer delivery. Generic cards set the file format and send several photos separately or together. Both editor cards can offer Edit Original. Changing a custom program’s strategy resets its options and default action. <a href="prototypes/edit-in-dialog.html">Chooser prototype</a> and <a href="prototypes/edit-in-settings.html">settings prototype</a>.</td><td>Jakob's law (Lightroom)</td></tr>
<tr><td>Theming</td><td>18 tokens per theme, 8 built-ins plus imported JSON. Use the theme picker above to try them.</td><td>Consistency</td></tr></table></div></section>'''
CL = [
    ('Consolidate remaining field, menu, spinner, and tooltip recipes',
     'Dialog accessibility (role, focus trap, focus return) is now shared via <code>useDialogFocus.ts</code>, while text fields, menus, spinners, and tooltips still have a few per-area CSS recipes.',
     'Reuse one shared class/component recipe for recurring fields, menus, spinners, and tooltips as those areas are touched.',
     'Text fields, menus, spinners, and tooltips'),
]
cl = '<ol class="ds-cleanup">' + ''.join(
    f'<li><h3>{title}</h3><dl><dt>Problem</dt><dd>{problem}</dd>'
    f'<dt>Proposed change</dt><dd>{change}</dd><dt>Touches</dt><dd>{touches}</dd></dl></li>'
    for title, problem, change, touches in CL
) + '</ol>'
TOC=[('overview','Overview'),('foundations','Foundations'),('atoms','Atoms'),('c-button','Button'),('c-tool','Icon button'),('c-field','Field and select'),('c-slider','Slider'),('c-switch','Switch, checkbox, radio'),('c-segmented','Segmented'),('c-swatch','Swatch, tag, kbd'),('c-help','Help tooltip'),('c-feedback','Spinner, status'),('c-warn','Warning banner'),('molecules','Molecules'),('c-panel','Panels and collapse'),('c-editing-presets','Editing Presets'),('c-module','Module card'),('c-pref','Preferences row'),('c-menu','Menus'),('c-search','Search and chips'),('c-graphs','Histogram and curve'),('c-look','Look pad and colors'),('c-radiocard','Radio card'),('organisms','Organisms'),('c-dialog','Dialog'),('c-prefs','Preferences sheet'),('c-shell','App shell'),('c-banner','Banner and tour'),('c-tethering','Tethering controls'),('c-assistant','Assistant control'),('c-geotag','Map · Geotag panel'),('patterns','Patterns'),('cleanup','Cleanup list'),('coverage','Seen vs inferred')]
TOC = TOC[:TOC.index(('organisms','Organisms'))] + [(id, title) for id,title,_,_ in AUDIT_MOLECULES] + TOC[TOC.index(('organisms','Organisms')):]
TOC = TOC[:TOC.index(('patterns','Patterns'))] + [(id, title) for id,title,_,_ in AUDIT_ORGANISMS] + TOC[TOC.index(('patterns','Patterns')):]
TOC.insert(TOC.index(('patterns','Patterns')), ('c-captured-dialogs','Captured dialogs'))
toc=''.join(f'<a href="#{i}" class="{"l1" if not i.startswith("c-") else ""}">{t}</a>' for i,t in TOC)+'<a class="l1" href="prototypes/edit-in-dialog.html">Prototype: Edit In chooser</a><a class="l1" href="prototypes/edit-in-settings.html">Prototype: Edit In settings</a>'
WARN='<article class="ds-comp" id="c-warn"><h3>Warning banner<span class="lvl">Atom</span><span class="seen">PhotoCraft chooser</span></h3>\n<p class="purpose">A short, persistent note above a set of choices, for a consequence the user can’t see from the current view (an unavailable default, a read-only destination or a change before launch).</p>\n<dl class="ds-meta">\n<dt>Anatomy</dt><dd>A heading and explanation on <code>--card</code>, 12px <code>--text</code>, a 3px left bar in the warning color.</dd>\n<dt>States</dt><dd>A saved default can be unavailable. When the launch recheck refuses an action, keep the chooser open and announce the warning. Use the red bar when every action is unavailable.</dd>\n<dt>Copy</dt><dd>Start the launch refusal with “Changed since you opened this.” Name the file, say that nothing started, and invite a different choice.</dd>\n<dt>A11y</dt><dd>Text is <code>--text</code> on card (16.5:1 in Dark), not <code>--text-3</code>. The bar is not the only cue (WCAG 1.4.1). Include the banner in the dialog’s <code>aria-describedby</code>.</dd>\n<dt>Source</dt><dd><code>EditInChoiceDialog.tsx</code> renders the <code>.edit-in-warning</code> style. The warning color is <code>#f5b041</code>.</dd>\n</dl>\n<div class="ds-ex "><div class="label">Sharing refusal, read-only notes, and large output</div><div class="demo on-panel col"><div class="warn-banner" role="alert"><b>Changed since you opened this.</b> Mountain trail.tif now shares its file with another version, so Edit Original is no longer available. Nothing was started. Choose another option.</div><div class="warn-banner info">Mountain trail-Edit.tif is read-only, so it can’t be edited in place. Its folder is writable, so copies work.</div><div class="warn-banner block"><b>Nothing can run on this read-only volume.</b> Archive_RO is mounted read-only, so Immage can’t save anything beside this photo or change the original. Mount it with write access, or copy the photos to a local folder and open them from there. Cancel closes this.</div><div class="warn-banner"><b>This layered stack exceeds the 2 GiB classic TIFF limit (~2.6 GiB estimated),</b> so Immage will hand it to PhotoCraft as a <b>.psb</b> file instead of .tif. Immage can’t display .psb files yet, so the result won’t appear here. To bring the finished image back into Immage, save a flattened 16-bit TIFF from PhotoCraft beside the source (e.g. DSC04812-flattened.tif). You can still launch PhotoCraft.</div></div><div class="code"><button class="btn small copy" data-copy="snip-warn1">Copy</button><pre id="snip-warn1"><code>&lt;div class=&quot;warn-banner&quot; role=&quot;alert&quot;&gt;&lt;b&gt;Changed since you opened this.&lt;/b&gt; Mountain trail.tif now shares its file with another version, so Edit Original is no longer available. Nothing was started. Choose another option.&lt;/div&gt;&lt;div class=&quot;warn-banner info&quot;&gt;Mountain trail-Edit.tif is read-only, so it can’t be edited in place. Its folder is writable, so copies work.&lt;/div&gt;</code></pre></div></div>\n<div class="ds-dodont"><div class="do"><b>Do</b>Put the note above the choices, and keep the affected row’s own explanation too.</div><div class="dont"><b>Don\'t</b>Use <code>--text-3</code>, or rely on the amber bar without the sentence.</div></div>\n</article>'
RADIO='<article class="ds-comp" id="c-radiocard"><h3>Radio card<span class="lvl">Molecule</span><span class="seen">PhotoCraft chooser</span></h3>\n<p class="purpose">A full-row radio for a choice that needs a sentence of explanation, used in the Edit In dialog. The whole row is the hit target.</p>\n<dl class="ds-meta">\n<dt>Anatomy</dt><dd>Custom radio dot, bold label, 12px <code>--text-2</code> description, optional disabled reason under the description.</dd>\n<dt>States</dt><dd>Default, hover, checked (filled dot plus 1px inset accent ring on <code>--inset</code>), disabled (label faded, reason stays at full contrast), focus-visible (2px <code>--focus</code> ring, 2px offset).</dd>\n<dt>Behavior</dt><dd>One tab stop for the group. Arrows, Home, and End move and check enabled rows. Space checks the focused row. A launch refusal focuses the first available option, or Cancel when every action is unavailable.</dd>\n<dt>Copy</dt><dd>Label is Title Case. Description is one or two sentences that name the file and the consequence. Keep the disabled reason readable below the description.</dd>\n<dt>A11y</dt><dd>Parent is <code>role="radiogroup"</code> labelled by the lead. Each radio’s <code>aria-describedby</code> points at its description and, when disabled, its reason. Selection is never colour alone. Reason text is not faded (spec §7).</dd>\n<dt>Source</dt><dd><code>EditInChoiceDialog.tsx</code> renders the <code>.edit-in-option</code> style.</dd>\n</dl>\n<div class="ds-ex stack"><div class="label">Checked default, a disabled Original with a visible reason</div><div class="demo on-panel col"><div class="warn-banner info">Mountain trail-Edit.tif is read-only, so it can’t be edited in place. Its folder is writable, so copies work.</div>\n<div role="radiogroup" aria-labelledby="rc-lead" style="width:100%;max-width:480px">\n<p id="rc-lead" style="margin:0 0 8px;color:var(--text)">How do you want to open <b>Mountain trail-Edit.tif</b>?</p>\n<div class="radio-card" role="radio" aria-checked="true" tabindex="0" aria-describedby="rc-d1">\n  <span class="fe-dot"></span>\n  <span><span class="radio-card-label">Edit a Copy with Immage Adjustments</span>\n  <span class="radio-card-desc" id="rc-d1">Saves Mountain trail-Edit-Edit.tif beside this photo with your Immage edits baked in. Layers are merged.</span></span>\n</div>\n<div class="radio-card" role="radio" aria-checked="false" tabindex="-1" aria-describedby="rc-d2">\n  <span class="fe-dot"></span>\n  <span><span class="radio-card-label">Edit a Copy</span>\n  <span class="radio-card-desc" id="rc-d2">Saves Mountain trail-Edit-Edit.tif beside this photo with its layers and metadata. It starts without your Immage edits.</span></span>\n</div>\n<div class="radio-card" role="radio" aria-checked="false" aria-disabled="true" tabindex="-1" aria-describedby="rc-d3 rc-r3">\n  <span class="fe-dot"></span>\n  <span><span class="radio-card-label">Edit Original</span>\n  <span class="radio-card-desc" id="rc-d3">Opens Mountain trail-Edit.tif itself. Saving in PhotoCraft overwrites it; no new file is made.</span>\n  <span class="radio-card-reason" id="rc-r3">Not available: the file is read-only.</span></span>\n</div>\n</div></div><div class="code"><button class="btn small copy" data-copy="snip-radio1">Copy</button><pre id="snip-radio1"><code>&lt;div class=&quot;warn-banner info&quot;&gt;Mountain trail-Edit.tif is read-only, so it can’t be edited in place. Its folder is writable, so copies work.&lt;/div&gt;\n&lt;div role=&quot;radiogroup&quot; aria-labelledby=&quot;rc-lead&quot; style=&quot;width:100%;max-width:480px&quot;&gt;\n&lt;p id=&quot;rc-lead&quot; style=&quot;margin:0 0 8px;color:var(--text)&quot;&gt;How do you want to open &lt;b&gt;Mountain trail-Edit.tif&lt;/b&gt;?&lt;/p&gt;\n&lt;div class=&quot;radio-card&quot; role=&quot;radio&quot; aria-checked=&quot;true&quot; tabindex=&quot;0&quot; aria-describedby=&quot;rc-d1&quot;&gt;\n  &lt;span class=&quot;fe-dot&quot;&gt;&lt;/span&gt;\n  &lt;span&gt;&lt;span class=&quot;radio-card-label&quot;&gt;Edit a Copy with Immage Adjustments&lt;/span&gt;\n  &lt;span class=&quot;radio-card-desc&quot; id=&quot;rc-d1&quot;&gt;Saves Mountain trail-Edit-Edit.tif beside this photo with your Immage edits baked in. Layers are merged.&lt;/span&gt;&lt;/span&gt;\n&lt;/div&gt;\n&lt;div class=&quot;radio-card&quot; role=&quot;radio&quot; aria-checked=&quot;false&quot; tabindex=&quot;-1&quot; aria-describedby=&quot;rc-d2&quot;&gt;\n  &lt;span class=&quot;fe-dot&quot;&gt;&lt;/span&gt;\n  &lt;span&gt;&lt;span class=&quot;radio-card-label&quot;&gt;Edit a Copy&lt;/span&gt;\n  &lt;span class=&quot;radio-card-desc&quot; id=&quot;rc-d2&quot;&gt;Saves Mountain trail-Edit-Edit.tif beside this photo with its layers and metadata. It starts without your Immage edits.&lt;/span&gt;&lt;/span&gt;\n&lt;/div&gt;\n&lt;div class=&quot;radio-card&quot; role=&quot;radio&quot; aria-checked=&quot;false&quot; aria-disabled=&quot;true&quot; tabindex=&quot;-1&quot; aria-describedby=&quot;rc-d3 rc-r3&quot;&gt;\n  &lt;span class=&quot;fe-dot&quot;&gt;&lt;/span&gt;\n  &lt;span&gt;&lt;span class=&quot;radio-card-label&quot;&gt;Edit Original&lt;/span&gt;\n  &lt;span class=&quot;radio-card-desc&quot; id=&quot;rc-d3&quot;&gt;Opens Mountain trail-Edit.tif itself. Saving in PhotoCraft overwrites it; no new file is made.&lt;/span&gt;\n  &lt;span class=&quot;radio-card-reason&quot; id=&quot;rc-r3&quot;&gt;Not available: the file is read-only.&lt;/span&gt;&lt;/span&gt;\n&lt;/div&gt;\n&lt;/div&gt;</code></pre></div></div>\n<div class="ds-dodont"><div class="do"><b>Do</b>Keep the safe default selected when Original is unavailable, and leave the reason readable.</div><div class="dont"><b>Don\'t</b>Preselect Edit Original because the copies are unavailable, or hide the reason in a tooltip.</div></div>\n</article>'
atoms=''.join(C[:9])+WARN; mols=''.join(C[9:15])+RADIO; orgs=''.join(C[15:])
mols += ''.join(component(id,'Molecule',title,purpose,demo) for id,title,purpose,demo in AUDIT_MOLECULES)
orgs += ''.join(component(id,'Organism',title,purpose,demo,label='Example' if id=='c-collections' else 'Try the controls') for id,title,purpose,demo in AUDIT_ORGANISMS)
P = P.replace('</section>', ''.join(ex(label,demo,'stack') for label,demo in PATTERN_EXAMPLES) + '</section>')
orgs += comp('c-captured-dialogs','Organism','Captured dialogs','Compare dialog widths, choices, and footer layouts.', [], [ex(label,demo,'stack') for label,demo in AUDIT_DIALOGS], 'Name the action on the primary button.', 'Use one width for every dialog.', seen='seen in audit captures')
F=f'''<section id="foundations"><h2 class="ds-h2">Foundations</h2><p class="lead">All values come from <code>app/src</code> stylesheets and <code>themes.ts</code>; see <code>css/tokens.css</code> for line refs. Swatches and ratios update with the theme picker.</p>
<h3>Theme colors (18 tokens)</h3><div class="ds-swatches">{sw}</div><h3>Hard-coded colors</h3><div class="ds-swatches">{sw2}</div>
<h3 id="contrast-title">Contrast (live, WCAG 2.2 AA)</h3><div class="ds-table-scroll" role="region" aria-labelledby="contrast-title" tabindex="0"><table class="ds-table"><tr><th></th><th>Use</th><th>Pair</th><th>Ratio</th><th>Needs</th><th>Result</th></tr>{ct}</table></div>
<h3>Type</h3><p>Poppins (bundled by the app, OFL), default weight 500, line-height 1.4.</p>
{''.join(f'<div class="ds-type-row"><span class="meta">--fs-{k} {v}px</span><span style="font-size:{v}px;font-weight:{w}">{s}</span><span class="meta">{u}</span></div>' for k,v,w,s,u in [('title',18,700,'Adjustments','panel and dialog titles, 700'),('card',15,600,'Basic','card titles, 600'),('body',13,500,'Exposure, menus, tabs','body, 500'),('small',12,500,'interface colors; applies immediately','hints, small buttons'),('caption',11,600,'<span style="letter-spacing:.06em;text-transform:uppercase">Workspace</span>','group labels, caps'),('micro',10,600,'ARW','badges')])}
<h3>Spacing (source tokens)</h3><div class="ds-scale">{''.join(f'<figure><div class="box" style="width:{v}px;height:{v}px"></div>{v}px</figure>' for v in [2,4,6,8,10,12,16,24])}</div>
<h3>Radius</h3><div class="ds-scale">{''.join(f'<figure><div class="ds-rad" style="border-radius:{v}"></div>{v}<br>{u}</figure>' for v,u in [('14px','panel'),('12px','card'),('9px','control'),('8px','menu'),('7px','segment, field'),('6px','most used'),('5px','menu item'),('999px','pill')])}</div>
<h3>Elevation</h3><div class="ds-scale" style="gap:24px">{''.join(f'<div class="ds-elev" style="box-shadow:var(--shadow-{k})">{k}</div>' for k in ['tip','menu','banner','dialog'])}</div>
<h3>Motion</h3><p>Fast 0.12s, base 0.15s, fade 0.18s, slide 0.22s with <code>cubic-bezier(0.2, 0.8, 0.2, 1)</code>; spinner 0.8s. Reduced motion honored only in Find and analysis spinners today.</p><div class="ds-motion-track" id="mt1" style="transition:none"><div class="ds-motion" style="transition:left .22s cubic-bezier(.2,.8,.2,1)"></div></div><p><button class="btn small" data-motion="mt1">Play 0.22s slide</button></p>
<h3>Z-index and layout</h3><p>Overlay 5 · local tooltip 10 · drawer 30 · chrome 40 · menu 60 · modal 70 · tour 100 · drop target 110 · select menu 1000 · help tip 10000. Window grid 300 · 8 · 1fr · 8 · 360px. No media-query breakpoints; container queries at 220px (navigator) and 1020 / 775 / 550px (bottom toolbar).</p></section>'''
COV='''<section id="coverage"><h2 class="ds-h2">Seen vs inferred</h2>
<p><b>Seen in Immage 0.49.1 audit captures.</b> Dark, Light and Darktable Grey themes. Editor and Library shells, Navigator, Folders, Collections, Find, grid culling, filmstrip, toolbar, Metadata, History, Basic adjustments, Tone Curve Point and Parametric, and the Advanced stack. Masks, Crop, Heal, Zone System, Film Simulation loading, Film Negative and Print. The Preferences help popover and the seven-step tour with spotlight and callouts.</p>
<p><b>New Photos and About.</b> Capture 37 shows Profile, Exposure and the Auto Tone heading. The Apply Auto row follows the app source below the capture boundary. Capture 42 shows the Immage license notice and the Maps attribution. The two Maps buttons preview their actions on this site.</p>
<p><b>Round 2 Preferences.</b> Seen in captures 39–41: Plugins empty state, the top of Immich and the top of Immage Accelerator. Plugin preset cards, Test results, stored-key pill, paste-code fields, and the Immich Duplicates and Opening Search Results cards are source-only. The Performance and Modules disclosures follow fresh installed-app captures and share one markup pattern with the reveal molecule. The inline help disclosure is a demo substitute for the app’s portal tooltip.</p>
<p><b>Folder tree.</b> The three folder levels and selected row follow the installed-app capture. Hover the row to see Remove from List. The plus on the selected day-folder row was seen in the owner reference. Its action is illustrative. Keyboard navigation in this example is a recommendation.</p>
<p><b>Seen dialogs.</b> Export, Rename, Capture Time, HDR Merge, Panorama Merge, Denoise, Backup, Keyboard Shortcuts, Support Bundle, Copy Settings, Module Order, Performance tuner, and the Film Negative warning. Move uses a native picker outside the browser example scope.</p>
<p><b>Source (production).</b> The Geotag panel, grouped drafts, map drop state and large-map target strip follow current production source, not the 0.49.1 captures. Their map artwork and thumbnails are schematic sample data.</p>\n<p><b>Inferred.</b> Update banner, Film Simulation controls beyond loading, Reset Photos confirmation, expanded Keywording, toasts, toolbar tooltips, per-control focus states, individual module cards, Windows menubar, number field, color wheel, keyword chips, curve RGB channels, and preset and film tiles.</p></section>'''
page=f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Immage design system</title>
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="css/tokens.css"><link rel="stylesheet" href="css/components.css"><link rel="stylesheet" href="css/site.css"></head>
<body class="ds"><a class="ds-skip btn" href="#main">Skip to content</a><span id="ds-probe" hidden></span>
<header class="ds-top"><span class="brand">Immage design system<small>v0.49.1 audit</small></span><span class="spacer"></span><label>Theme <select class="select" data-theme-select aria-label="Theme"></select></label></header>
<nav class="ds-side" aria-label="Contents">{toc}</nav>
<main class="ds-main" id="main"><section id="overview"><h1 class="ds-h1">Immage design system</h1><p class="lead">A working inventory of Immage's interface, built from <code>app/src</code> for prototyping before changing the app. Components look the way the app draws them today. Examples sit next to their HTML and work from disk. Controls use sample data.</p><p class="lead">See <code>inventory.md</code> for the source map.</p></section>
{F}<section id="atoms"><h2 class="ds-h2">Atoms</h2></section>{atoms}<section id="molecules"><h2 class="ds-h2">Molecules</h2></section>{mols}<section id="organisms"><h2 class="ds-h2">Organisms</h2></section>{orgs}{P}
<section id="cleanup"><h2 class="ds-h2">Cleanup list (ranked)</h2><p class="lead">These are recommendations for future changes. The component examples show the current app.</p>{cl}</section>{COV}</main>
<script src="js/themes.js"></script><script src="js/components.js"></script><script src="js/site.js"></script></body></html>'''
out=sys.argv[1] if len(sys.argv)>1 else D+'index.html'
open(out,'w').write(page)
print(len(page), out)
