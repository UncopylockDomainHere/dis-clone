/* ===== cropper.js — full-image view with drag-select crop area ===== */
(() => {
const { el } = DC;

/* DC.cropImage(file, { aspect, circle, outSize, title }) → Promise<dataURL|null>
   Shows the WHOLE image (letterboxed). Drag a box to select the crop region;
   the box locks to `aspect`. Drag inside to move, corner handle to resize,
   or drag on empty space to draw a fresh selection. */
DC.cropImage = (file, { aspect = 1, circle = false, outSize = 512, title = 'Edit Image' } = {}) => new Promise(resolve => {
  const reader = new FileReader();
  reader.onload = () => { const img = new Image(); img.onload = () => open(img, resolve, { aspect, circle, outSize, title }); img.onerror = () => resolve(null); img.src = reader.result; };
  reader.onerror = () => resolve(null);
  reader.readAsDataURL(file);
});

function open(img, resolve, opts) {
  const STAGE_W = 440, STAGE_H = 340;
  // fit the whole image inside the stage (contain)
  const fit = Math.min(STAGE_W / img.width, STAGE_H / img.height);
  const dispW = img.width * fit, dispH = img.height * fit;
  const offX = (STAGE_W - dispW) / 2, offY = (STAGE_H - dispH) / 2;

  const stage = el('div', { class: 'cropper-stage2' });
  stage.style.width = STAGE_W + 'px'; stage.style.height = STAGE_H + 'px';
  const imgEl = el('img', { src: img.src, class: 'crop-full', draggable: 'false' });
  imgEl.style.left = offX + 'px'; imgEl.style.top = offY + 'px'; imgEl.style.width = dispW + 'px'; imgEl.style.height = dispH + 'px';
  const sel = el('div', { class: 'crop-sel' + (opts.circle ? ' circle' : '') });
  const handle = el('div', { class: 'crop-handle' });
  sel.append(handle);
  stage.append(imgEl, sel);

  // selection state in stage coords
  let s = { x: 0, y: 0, w: 0, h: 0 };
  // start with the largest aspect box that fits the image
  (function initSel() {
    let w = dispW, h = w / opts.aspect;
    if (h > dispH) { h = dispH; w = h * opts.aspect; }
    w *= 0.85; h *= 0.85;
    s = { x: offX + (dispW - w) / 2, y: offY + (dispH - h) / 2, w, h };
  })();
  function clampSel() {
    s.w = Math.max(24, Math.min(s.w, dispW)); s.h = s.w / opts.aspect;
    if (s.h > dispH) { s.h = dispH; s.w = s.h * opts.aspect; }
    s.x = Math.max(offX, Math.min(offX + dispW - s.w, s.x));
    s.y = Math.max(offY, Math.min(offY + dispH - s.h, s.y));
  }
  function draw() {
    clampSel();
    sel.style.left = s.x + 'px'; sel.style.top = s.y + 'px'; sel.style.width = s.w + 'px'; sel.style.height = s.h + 'px';
  }

  const pt = e => { const r = stage.getBoundingClientRect(); const t = e.touches ? e.touches[0] : e; return { x: t.clientX - r.left, y: t.clientY - r.top }; };
  let mode = null, start = null, orig = null;
  const onDown = e => {
    const p = pt(e);
    if (e.target === handle) { mode = 'resize'; }
    else if (p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h) { mode = 'move'; }
    else { mode = 'new'; s.x = Math.max(offX, Math.min(p.x, offX + dispW)); s.y = Math.max(offY, Math.min(p.y, offY + dispH)); s.w = 24; s.h = 24 / opts.aspect; }
    start = p; orig = { ...s };
    e.preventDefault();
  };
  const onMove = e => {
    if (!mode) return;
    const p = pt(e), dx = p.x - start.x, dy = p.y - start.y;
    if (mode === 'move') { s.x = orig.x + dx; s.y = orig.y + dy; }
    else if (mode === 'resize') { s.w = orig.w + dx; s.h = s.w / opts.aspect; }
    else if (mode === 'new') { const w = Math.max(24, Math.abs(p.x - start.x)); s.w = w; s.h = w / opts.aspect; s.x = Math.min(start.x, p.x); s.y = start.y; }
    draw();
  };
  const onUp = () => { mode = null; };
  stage.addEventListener('mousedown', onDown); window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
  stage.addEventListener('touchstart', onDown, { passive: false }); window.addEventListener('touchmove', onMove, { passive: false }); window.addEventListener('touchend', onUp);

  const cancelBtn = el('button', { class: 'btn ghost', text: 'Cancel' });
  const applyBtn = el('button', { class: 'btn primary', text: 'Apply' });
  const m = DC.modal({ title: opts.title, body: el('div', {}, stage, el('div', { class: 'cropper-hint', text: 'Drag a box over the image to choose the crop area. Drag inside to move it.' })), footer: [cancelBtn, applyBtn], onClose: () => finish(null) });
  m.box.classList.add('cropper-modal');

  let done = false;
  function finish(v) { if (done) return; done = true; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); window.removeEventListener('touchmove', onMove); m.close(); resolve(v); }
  cancelBtn.onclick = () => finish(null);
  applyBtn.onclick = () => {
    // map selection (stage coords) → source image pixels
    const srcX = (s.x - offX) / fit, srcY = (s.y - offY) / fit, srcW = s.w / fit, srcH = s.h / fit;
    const outW = opts.outSize, outH = Math.round(opts.outSize / opts.aspect);
    const canvas = el('canvas'); canvas.width = outW; canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, outW, outH);
    canvas.toBlob(blob => {
      if (!blob) return finish(canvas.toDataURL('image/png'));
      const fr = new FileReader(); fr.onload = () => finish(fr.result); fr.readAsDataURL(blob);
    }, 'image/png', 0.92);
  };

  draw();
}
})();
