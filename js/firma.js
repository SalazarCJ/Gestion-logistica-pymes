// Panel de firma en <canvas> con eventos de puntero (dedo, lápiz o mouse).

export function crearFirma(canvas) {
  const ctx = canvas.getContext('2d');
  let trazos = 0;
  let dibujando = false;
  let ultimo = null;

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function preparar() {
    const r = canvas.getBoundingClientRect();
    if (!r.width) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, r.width, r.height);
    ctx.strokeStyle = '#0f1b2d';
    ctx.fillStyle = '#0f1b2d';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    trazos = 0;
    canvas.dispatchEvent(new Event('firma'));
  }

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    dibujando = true;
    ultimo = pos(e);
    ctx.beginPath();
    ctx.arc(ultimo.x, ultimo.y, 1.2, 0, Math.PI * 2);
    ctx.fill();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dibujando) return;
    const eventos = e.getCoalescedEvents?.() ?? [e];
    ctx.beginPath();
    ctx.moveTo(ultimo.x, ultimo.y);
    for (const ev of eventos) {
      const p = pos(ev);
      ctx.lineTo(p.x, p.y);
      ultimo = p;
    }
    ctx.stroke();
  });
  const terminar = () => {
    if (!dibujando) return;
    dibujando = false;
    trazos++;
    canvas.dispatchEvent(new Event('firma'));
  };
  canvas.addEventListener('pointerup', terminar);
  canvas.addEventListener('pointercancel', terminar);

  return {
    preparar,
    limpiar: preparar,
    vacia: () => trazos === 0,
    aDataURL: () => canvas.toDataURL('image/png'),
  };
}
