// Visual email editor: text styles, sizes, colours, alignment, links, buttons, images, dividers,
// variables, undo/redo, HTML view and a desktop/mobile preview. Click any link, button or image in
// the email to change it (URL, text, colours, size) or remove it.
// Returns { el, getHtml(), setHtml(html) }.
window.createEditor = function createEditor(initialHtml, opts = {}) {
  const wrap = document.createElement('div'); wrap.className = 'editor-wrap';
  wrap.innerHTML = `
    <div class="toolbar">
      <select data-act="block" title="Text style"><option value="">Style</option><option value="P">Paragraph</option><option value="H1">Title</option><option value="H2">Heading</option><option value="H3">Subheading</option></select>
      <select data-act="size" title="Font size"><option value="">Size</option><option>12</option><option>14</option><option>15</option><option>16</option><option>18</option><option>22</option><option>28</option><option>36</option></select>
      <span class="sep"></span>
      <button data-cmd="bold" title="Bold"><b>B</b></button><button data-cmd="italic" title="Italic"><i>I</i></button><button data-cmd="underline" title="Underline"><u>U</u></button><button data-cmd="strikeThrough" title="Strikethrough"><s>S</s></button>
      <label class="tcolor" title="Text colour"><span style="border-bottom:3px solid #FF7A18">A</span><input type="color" data-act="color" value="#ff7a18"></label>
      <label class="tcolor" title="Highlight"><span style="background:#fff3a3;padding:0 3px">ab</span><input type="color" data-act="hilite" value="#fff3a3"></label>
      <span class="sep"></span>
      <button data-cmd="justifyLeft" title="Align left">⇤</button><button data-cmd="justifyCenter" title="Center">↔</button><button data-cmd="justifyRight" title="Align right">⇥</button>
      <button data-cmd="insertUnorderedList" title="Bullets">• List</button><button data-cmd="insertOrderedList" title="Numbers">1. List</button>
      <span class="sep"></span>
      <button data-act="link" title="Link">🔗 Link</button><button data-act="button" title="Button">▭ Button</button><button data-act="image" title="Image">🖼 Image</button><button data-act="divider" title="Divider">― Line</button><button data-act="spacer" title="Empty space">↕ Space</button>
      <span class="sep"></span>
      <select data-act="var" title="Personalise"><option value="">{ } Variable</option><option>{{first_name}}</option><option>{{name}}</option><option>{{email}}</option><option>{{company}}</option><option>{{unsubscribe}}</option></select>
      <span class="sep"></span>
      <button data-act="undo" title="Undo">↶</button><button data-act="redo" title="Redo">↷</button><button data-cmd="removeFormat" title="Clear formatting">⌫</button>
      <span class="grow"></span>
      <button data-act="preview" title="Preview">👁 Preview</button><button data-act="html" title="Edit HTML">&lt;/&gt; HTML</button>
    </div>
    <div class="propbar" hidden></div>
    <div class="editable" contenteditable="true" spellcheck="true"></div>
    <textarea class="source" hidden spellcheck="false"></textarea>
    <div class="preview" hidden><div class="pv-tabs"><button type="button" data-pv="desktop" class="active">🖥 Desktop</button><button type="button" data-pv="mobile">📱 Mobile</button><span class="pv-note">Preview with sample data · {{first_name}} = Alex</span></div><div class="pv-stage"><iframe sandbox="" class="pv-frame"></iframe></div></div>`;
  const ed = wrap.querySelector('.editable'); const src = wrap.querySelector('.source'); const bar = wrap.querySelector('.propbar');
  const pv = wrap.querySelector('.preview'); const frame = wrap.querySelector('.pv-frame');
  let saved = null;
  const keep = () => { const s = window.getSelection(); if (s.rangeCount && ed.contains(s.anchorNode)) saved = s.getRangeAt(0).cloneRange(); };
  const restore = () => { ed.focus(); if (saved) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(saved); } };
  ['keyup', 'mouseup', 'blur'].forEach((ev) => ed.addEventListener(ev, keep));
  const safeUrl = (u) => { const v = String(u || '').trim(); if (!v || /^(javascript|data|vbscript):/i.test(v)) return ''; return /^(https?:\/\/|mailto:|tel:|\{\{)/i.test(v) ? v : `https://${v}`; };
  const escAttr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const toHex = (c, d = '#000000') => {
    if (!c) return d; if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(c)) return `#${c.slice(1).split('').map((x) => x + x).join('')}`.toLowerCase();
    const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i); return m ? `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : d;
  };
  const changed = () => opts.onChange && opts.onChange();
  const exec = (cmd, arg = null, css = false) => { restore(); document.execCommand('styleWithCSS', false, css); document.execCommand(cmd, false, arg); keep(); changed(); };
  const insert = (html) => exec('insertHTML', html);
  ed.addEventListener('input', changed);
  ed.addEventListener('paste', (e) => { // paste as plain text (Word/Docs HTML hurts deliverability)
    e.preventDefault(); document.execCommand('insertText', false, (e.clipboardData || window.clipboardData).getData('text/plain'));
  });

  // ---- property bar (used to insert and to edit links, buttons and images)
  function props(title, fields, onApply, onRemove) {
    bar.innerHTML = `<b class="pb-title">${title}</b>${fields.map((f) => (f.type === 'select'
      ? `<label>${f.label}<select data-k="${f.k}">${f.options.map(([v, t]) => `<option value="${v}" ${v === f.v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`
      : `<label class="${f.type === 'color' ? 'pb-color' : f.wide ? 'pb-wide' : ''}">${f.label}<input data-k="${f.k}" type="${f.type || 'text'}" value="${escAttr(f.v ?? '')}" placeholder="${escAttr(f.ph || '')}" ${f.min != null ? `min="${f.min}" max="${f.max}"` : ''}></label>`)).join('')}
      <button type="button" class="btn primary pb-ok">${onRemove ? 'Apply' : 'Insert'}</button>${onRemove ? '<button type="button" class="btn danger pb-rm">Remove</button>' : ''}<button type="button" class="btn ghost pb-x">✕</button>`;
    bar.hidden = false;
    const val = () => Object.fromEntries([...bar.querySelectorAll('[data-k]')].map((i) => [i.dataset.k, i.value]));
    bar.querySelector('.pb-ok').onclick = () => { onApply(val()); bar.hidden = true; changed(); };
    bar.querySelector('.pb-x').onclick = () => { bar.hidden = true; };
    if (onRemove) bar.querySelector('.pb-rm').onclick = () => { onRemove(); bar.hidden = true; changed(); };
    const first = bar.querySelector('input'); if (first) first.focus();
  }
  const btnHtml = (v) => `<p style="text-align:${v.align || 'center'};margin:24px 0"><a class="btn-email" href="${escAttr(safeUrl(v.url))}" style="display:inline-block;background:${v.bg};color:${v.fg};padding:13px 28px;border-radius:${Number(v.radius) || 0}px;text-decoration:none;font-weight:bold;font-size:15px;font-family:Arial,Helvetica,sans-serif">${escHtml(v.text || 'Learn more')}</a></p>`;
  const isButton = (a) => a.classList.contains('btn-email') || (/inline-block/.test(a.style.display) && !!(a.style.background || a.style.backgroundColor));
  const ALIGN = [['left', 'Left'], ['center', 'Center'], ['right', 'Right']];

  function editLink(a) {
    if (isButton(a)) {
      const p = a.parentElement;
      props('Button', [
        { k: 'text', label: 'Text', v: a.textContent }, { k: 'url', label: 'Link', v: a.getAttribute('href'), wide: true },
        { k: 'bg', label: 'Colour', type: 'color', v: toHex(a.style.backgroundColor || a.style.background, '#ff7a18') },
        { k: 'fg', label: 'Text', type: 'color', v: toHex(a.style.color, '#ffffff') },
        { k: 'radius', label: 'Rounded', type: 'number', v: parseInt(a.style.borderRadius, 10) || 0, min: 0, max: 40 },
        { k: 'align', label: 'Position', type: 'select', v: (p && p.style.textAlign) || 'center', options: ALIGN },
      ], (v) => {
        const u = safeUrl(v.url); if (u) a.setAttribute('href', u);
        a.textContent = v.text || 'Learn more'; a.classList.add('btn-email');
        a.style.background = v.bg; a.style.color = v.fg; a.style.borderRadius = `${Number(v.radius) || 0}px`;
        if (p && p !== ed) p.style.textAlign = v.align;
      }, () => { (p && p !== ed && p.children.length === 1 ? p : a).remove(); });
    } else {
      props('Link', [{ k: 'text', label: 'Text', v: a.textContent }, { k: 'url', label: 'Link', v: a.getAttribute('href'), wide: true }, { k: 'color', label: 'Colour', type: 'color', v: toHex(a.style.color, '#e0641a') }],
        (v) => { const u = safeUrl(v.url); if (u) a.setAttribute('href', u); if (v.text) a.textContent = v.text; a.style.color = v.color; },
        () => { a.replaceWith(document.createTextNode(a.textContent)); });
    }
  }
  function editImage(img) {
    const link = img.closest('a');
    props('Image', [
      { k: 'src', label: 'Image URL', v: img.getAttribute('src'), wide: true }, { k: 'width', label: 'Width %', type: 'number', v: parseInt(img.style.width, 10) || 100, min: 10, max: 100 },
      { k: 'href', label: 'Link (optional)', v: link ? link.getAttribute('href') : '', ph: 'https://…' }, { k: 'alt', label: 'Description', v: img.getAttribute('alt') || '' },
    ], (v) => {
      const s = safeUrl(v.src); if (/^https:\/\//i.test(s)) img.setAttribute('src', s);
      img.style.width = `${Math.max(10, Math.min(100, Number(v.width) || 100))}%`; img.style.maxWidth = '100%'; img.style.height = 'auto'; img.setAttribute('alt', v.alt || '');
      const h = safeUrl(v.href);
      if (h && link) link.setAttribute('href', h);
      else if (h) { const a = document.createElement('a'); a.href = h; img.replaceWith(a); a.appendChild(img); }
      else if (link) link.replaceWith(img);
    }, () => { (link || img).remove(); });
  }
  ed.addEventListener('click', (e) => {
    const img = e.target.closest('img'); if (img && ed.contains(img)) { e.preventDefault(); editImage(img); return; }
    const a = e.target.closest('a'); if (a && ed.contains(a)) { e.preventDefault(); editLink(a); }
  });

  // ---- toolbar
  wrap.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('mousedown', (e) => { e.preventDefault(); exec(b.dataset.cmd, b.dataset.arg || null); }));
  const sel = (act) => wrap.querySelector(`[data-act="${act}"]`);
  sel('block').addEventListener('change', (e) => { const v = e.target.value; e.target.value = ''; if (v) exec('formatBlock', v); });
  sel('size').addEventListener('change', (e) => {
    const px = e.target.value; e.target.value = ''; if (!px) return;
    exec('fontSize', '7');
    ed.querySelectorAll('font[size="7"]').forEach((f) => { const s = document.createElement('span'); s.style.fontSize = `${px}px`; s.innerHTML = f.innerHTML; f.replaceWith(s); });
    changed();
  });
  sel('color').addEventListener('change', (e) => exec('foreColor', e.target.value, true));
  sel('hilite').addEventListener('change', (e) => exec('hiliteColor', e.target.value, true));
  sel('undo').addEventListener('mousedown', (e) => { e.preventDefault(); exec('undo'); });
  sel('redo').addEventListener('mousedown', (e) => { e.preventDefault(); exec('redo'); });
  sel('link').addEventListener('mousedown', (e) => {
    e.preventDefault(); keep(); const text = window.getSelection().toString();
    props('New link', [{ k: 'text', label: 'Text', v: text, ph: 'Read more' }, { k: 'url', label: 'Link', ph: 'https://…', wide: true }], (v) => {
      const u = safeUrl(v.url); if (!u) return;
      if (text && v.text === text) exec('createLink', u); else insert(`<a href="${escAttr(u)}">${escHtml(v.text || u)}</a>`);
    });
  });
  sel('button').addEventListener('mousedown', (e) => {
    e.preventDefault(); keep();
    props('New button', [{ k: 'text', label: 'Text', v: 'Learn more' }, { k: 'url', label: 'Link', ph: 'https://…', wide: true }, { k: 'bg', label: 'Colour', type: 'color', v: '#ff7a18' }, { k: 'fg', label: 'Text', type: 'color', v: '#ffffff' },
      { k: 'radius', label: 'Rounded', type: 'number', v: 8, min: 0, max: 40 }, { k: 'align', label: 'Position', type: 'select', v: 'center', options: ALIGN }], (v) => { if (safeUrl(v.url)) insert(btnHtml(v)); });
  });
  sel('image').addEventListener('mousedown', (e) => {
    e.preventDefault(); keep();
    props('New image', [{ k: 'src', label: 'Image URL (hosted online)', ph: 'https://…/image.png', wide: true }, { k: 'width', label: 'Width %', type: 'number', v: 100, min: 10, max: 100 }, { k: 'href', label: 'Link (optional)', ph: 'https://…' }], (v) => {
      const s = safeUrl(v.src); if (!/^https:\/\//i.test(s)) return;
      const img = `<img src="${escAttr(s)}" alt="" style="width:${Math.max(10, Math.min(100, Number(v.width) || 100))}%;max-width:100%;height:auto;border-radius:8px">`;
      const h = safeUrl(v.href); insert(`<p style="text-align:center">${h ? `<a href="${escAttr(h)}">${img}</a>` : img}</p>`);
    });
  });
  sel('divider').addEventListener('mousedown', (e) => { e.preventDefault(); insert('<hr style="border:0;border-top:1px solid #e5e7eb;margin:24px 0"><p><br></p>'); });
  sel('spacer').addEventListener('mousedown', (e) => { e.preventDefault(); insert('<div style="height:24px;line-height:24px;font-size:1px">&nbsp;</div>'); });
  const varSel = sel('var');
  varSel.addEventListener('change', () => { const v = varSel.value; varSel.value = ''; if (v) exec('insertText', v); });
  const getHtml = () => (src.hidden ? ed.innerHTML : src.value);
  sel('html').addEventListener('mousedown', (e) => {
    e.preventDefault(); pv.hidden = true; bar.hidden = true;
    if (src.hidden) { src.value = ed.innerHTML; src.hidden = false; ed.hidden = true; } else { ed.innerHTML = src.value; src.hidden = true; ed.hidden = false; changed(); }
  });
  const SAMPLE = { first_name: 'Alex', name: 'Alex Martin', email: 'alex@example.com', company: 'Acme' };
  const renderPreview = () => {
    const html = getHtml().replace(/\{\{\s*unsubscribe(_url)?\s*\}\}/gi, '#').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_m, k) => escHtml(SAMPLE[k] ?? `[${k}]`));
    frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;padding:16px;font:14px/1.6 Arial,Helvetica,sans-serif;color:#1f2937;background:#fff">${html}</body></html>`;
  };
  sel('preview').addEventListener('mousedown', (e) => {
    e.preventDefault(); bar.hidden = true;
    if (pv.hidden) { if (!src.hidden) { ed.innerHTML = src.value; src.hidden = true; } renderPreview(); pv.hidden = false; ed.hidden = true; } else { pv.hidden = true; ed.hidden = false; }
  });
  pv.querySelectorAll('[data-pv]').forEach((b) => b.addEventListener('click', () => {
    pv.querySelectorAll('[data-pv]').forEach((x) => x.classList.toggle('active', x === b)); frame.classList.toggle('mobile', b.dataset.pv === 'mobile');
  }));
  src.addEventListener('input', changed);
  ed.innerHTML = initialHtml || '<p>Hi {{first_name}},</p><p></p><p>Best,<br>Your name</p><p style="font-size:12px;color:#888"><a href="{{unsubscribe}}">Unsubscribe</a></p>';
  return { el: wrap, getHtml, setHtml: (h) => { ed.innerHTML = h; src.value = h; if (!pv.hidden) renderPreview(); } };
};
