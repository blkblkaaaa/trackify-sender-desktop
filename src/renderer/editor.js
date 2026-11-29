// Small visual email editor: formatting toolbar, links, buttons, images, variables,
// and an HTML view. Returns { el, getHtml(), setHtml(html) }.
window.createEditor = function createEditor(initialHtml, opts = {}) {
  const wrap = document.createElement('div'); wrap.className = 'editor-wrap';
  wrap.innerHTML = `
    <div class="toolbar">
      <button data-cmd="bold" title="Bold"><b>B</b></button><button data-cmd="italic" title="Italic"><i>I</i></button><button data-cmd="underline" title="Underline"><u>U</u></button>
      <span class="sep"></span>
      <button data-cmd="formatBlock" data-arg="H2" title="Heading">H</button><button data-cmd="formatBlock" data-arg="P" title="Paragraph">¶</button>
      <button data-cmd="insertUnorderedList" title="Bullets">• List</button><button data-cmd="insertOrderedList" title="Numbers">1. List</button>
      <span class="sep"></span>
      <button data-act="link" title="Link">🔗 Link</button><button data-act="button" title="Button">▭ Button</button><button data-act="image" title="Image from URL">🖼 Image</button>
      <span class="sep"></span>
      <select data-act="var"><option value="">{ } Insert variable</option><option>{{first_name}}</option><option>{{name}}</option><option>{{email}}</option><option>{{company}}</option><option>{{unsubscribe}}</option></select>
      <span class="sep"></span>
      <button data-cmd="removeFormat" title="Clear formatting">⌫ Clear</button><button data-act="html" title="Edit HTML">&lt;/&gt; HTML</button>
    </div>
    <div class="linkbar" hidden><input placeholder="https://…" class="lb-url"><input placeholder="Button text" class="lb-text" hidden><button type="button" class="btn primary lb-ok">Insert</button><button type="button" class="btn ghost lb-cancel">Cancel</button></div>
    <div class="editable" contenteditable="true" spellcheck="true"></div>
    <textarea class="source" hidden spellcheck="false"></textarea>`;
  const ed = wrap.querySelector('.editable'); const src = wrap.querySelector('.source'); const bar = wrap.querySelector('.linkbar');
  const url = bar.querySelector('.lb-url'); const txt = bar.querySelector('.lb-text');
  let saved = null; let mode = null;
  const keep = () => { const s = window.getSelection(); if (s.rangeCount && ed.contains(s.anchorNode)) saved = s.getRangeAt(0).cloneRange(); };
  const restore = () => { ed.focus(); if (saved) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(saved); } };
  ed.addEventListener('keyup', keep); ed.addEventListener('mouseup', keep); ed.addEventListener('blur', keep);
  const safeUrl = (u) => (/^(https?:\/\/|mailto:|\{\{)/i.test(u.trim()) ? u.trim() : `https://${u.trim()}`);
  const escAttr = (s) => s.replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const changed = () => opts.onChange && opts.onChange();
  ed.addEventListener('input', changed);
  ed.addEventListener('paste', (e) => { // paste as plain text (avoids Word/Docs junk HTML that hurts deliverability)
    e.preventDefault(); const t = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, t);
  });
  wrap.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('mousedown', (e) => { e.preventDefault(); restore(); document.execCommand(b.dataset.cmd, false, b.dataset.arg || null); keep(); changed(); }));
  wrap.querySelector('[data-act="link"]').addEventListener('mousedown', (e) => { e.preventDefault(); keep(); mode = 'link'; txt.hidden = true; bar.hidden = false; url.value = ''; url.focus(); });
  wrap.querySelector('[data-act="button"]').addEventListener('mousedown', (e) => { e.preventDefault(); keep(); mode = 'button'; txt.hidden = false; bar.hidden = false; url.value = ''; txt.value = 'Learn more'; url.focus(); });
  wrap.querySelector('[data-act="image"]').addEventListener('mousedown', (e) => { e.preventDefault(); keep(); mode = 'image'; txt.hidden = true; bar.hidden = false; url.value = ''; url.placeholder = 'https://…/image.png (hosted image URL)'; url.focus(); });
  bar.querySelector('.lb-cancel').onclick = () => { bar.hidden = true; url.placeholder = 'https://…'; };
  bar.querySelector('.lb-ok').onclick = () => {
    if (!url.value.trim()) return; const u = escAttr(safeUrl(url.value)); restore();
    if (mode === 'link') { const sel = window.getSelection().toString(); if (sel) document.execCommand('createLink', false, u); else document.execCommand('insertHTML', false, `<a href="${u}">${u}</a>`); }
    if (mode === 'button') document.execCommand('insertHTML', false, `<p><a class="btn-email" href="${u}" style="display:inline-block;background:#FF7A18;color:#ffffff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">${escAttr(txt.value || 'Learn more')}</a></p>`);
    if (mode === 'image') document.execCommand('insertHTML', false, `<p><img src="${u}" alt="" style="max-width:100%;height:auto"></p>`);
    bar.hidden = true; url.placeholder = 'https://…'; keep(); changed();
  };
  const varSel = wrap.querySelector('[data-act="var"]');
  varSel.addEventListener('change', () => { if (!varSel.value) return; restore(); document.execCommand('insertText', false, varSel.value); varSel.value = ''; keep(); changed(); });
  wrap.querySelector('[data-act="html"]').addEventListener('mousedown', (e) => {
    e.preventDefault();
    if (src.hidden) { src.value = ed.innerHTML; src.hidden = false; ed.hidden = true; } else { ed.innerHTML = src.value; src.hidden = true; ed.hidden = false; changed(); }
  });
  src.addEventListener('input', changed);
  ed.innerHTML = initialHtml || '<p>Hi {{first_name}},</p><p></p><p>Best,<br>Your name</p><p style="font-size:12px;color:#888"><a href="{{unsubscribe}}">Unsubscribe</a></p>';
  return { el: wrap, getHtml: () => (src.hidden ? ed.innerHTML : src.value), setHtml: (h) => { ed.innerHTML = h; src.value = h; } };
};
