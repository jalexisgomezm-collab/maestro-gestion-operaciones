// Fecha de entrega programada de cada OT (11/12/2026)
// - Se calcula desde el plazo de la cotización, la fecha que indica la OC del cliente o una indicación del cliente.
// - Días hábiles: sin sábados, domingos ni feriados (tabla feriados).
// - Semáforo: verde en plazo · amarillo faltan <= aviso_dias · rojo vencida sin guía de salida.
// - Cada cambio de fecha queda en proyecto_entrega_cambios con su motivo.

const ORIGEN = { COTIZACION: 'Plazo de la cotización', OC_CLIENTE: 'Fecha de la OC del cliente', CLIENTE: 'Indicación del cliente', MANUAL: 'Fecha fijada a mano' };
const BASE = { OC: 'fecha de la OC del cliente', INGRESO: 'ingreso del equipo (guía de entrada)', PAGO: 'pago / adelanto del cliente', INICIO: 'fecha de inicio de la OT', OTRA: 'otra fecha' };
export const ORIGEN_ENTREGA = ORIGEN;

let _fer = null;
export async function feriados(sb) {
  if (_fer) return _fer;
  const { data } = await sb.from('feriados').select('fecha');
  _fer = new Set((data || []).map((f) => String(f.fecha).slice(0, 10)));
  return _fer;
}
const iso = (d) => d.toISOString().slice(0, 10);
const aFecha = (s) => new Date(String(s).slice(0, 10) + 'T12:00:00Z');
export function hoyISO() {
  return new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10); // hora de Perú
}

/** Suma n días (calendario o hábiles) a una fecha AAAA-MM-DD. */
export function sumarDias(base, n, habiles, fer) {
  if (!base || n == null || isNaN(n)) return null;
  const d = aFecha(base);
  if (!habiles) { d.setUTCDate(d.getUTCDate() + Number(n)); return iso(d); }
  let falta = Number(n);
  while (falta > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6 && !(fer && fer.has(iso(d)))) falta--;
  }
  return iso(d);
}
/** Días entre hoy y la fecha (negativo = vencida). */
export function diasHasta(fecha, desde = hoyISO()) {
  return Math.round((aFecha(fecha) - aFecha(desde)) / 86400000);
}

/** Interpreta el plazo escrito en la cotización: "7 días", "15 días hábiles después de recibida la OC", "3 semanas"… */
export function leerPlazo(texto) {
  const t = String(texto || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (!t.trim()) return null;
  if (/inmediat/.test(t) && !/\d/.test(t)) return { dias: 0, habiles: false, base: null };
  const m = t.match(/(\d+)\s*(?:a\s*\d+\s*)?(dias?|semanas?|meses?|mes)?/);
  if (!m) return null;
  let n = Number(m[1]); const u = m[2] || 'dias';
  if (/semana/.test(u)) n *= 7; else if (/mes/.test(u)) n *= 30;
  // si es un rango ("10 a 15 días") se toma el mayor
  const r = t.match(/(\d+)\s*a\s*(\d+)/); if (r && !/semana|mes/.test(u)) n = Math.max(Number(r[1]), Number(r[2]));
  const habiles = /habil/.test(t);
  let base = null;
  if (/\boc\b|orden de compra|orden de servicio|\bos\b|aprobaci|aceptaci/.test(t)) base = 'OC';
  else if (/recep|ingreso|llegada del equipo|recibido el equipo|recibir el equipo/.test(t)) base = 'INGRESO';
  else if (/pago|adelanto|abono|deposito/.test(t)) base = 'PAGO';
  return { dias: n, habiles, base };
}

/** Estado del semáforo. salida = fecha de la última guía de salida (si ya se entregó). */
export function estadoEntrega(fechaEntrega, salida, aviso = 3) {
  if (salida) {
    if (!fechaEntrega) return { cls: 'ok', txt: 'Entregado', det: `el ${fmt(salida)}` };
    const atraso = diasHasta(String(salida).slice(0, 10), String(fechaEntrega).slice(0, 10)) * -1;
    return atraso > 0
      ? { cls: 'tarde', txt: `Entregado con ${atraso} día${atraso === 1 ? '' : 's'} de atraso`, det: `el ${fmt(salida)}` }
      : { cls: 'ok', txt: 'Entregado a tiempo', det: `el ${fmt(salida)}` };
  }
  if (!fechaEntrega) return { cls: 'sin', txt: 'Sin fecha de entrega', det: '' };
  const d = diasHasta(fechaEntrega);
  if (d < 0) return { cls: 'rojo', txt: `Vencida hace ${-d} día${d === -1 ? '' : 's'}`, det: fmt(fechaEntrega), dias: d };
  if (d === 0) return { cls: 'amarillo', txt: 'Vence hoy', det: fmt(fechaEntrega), dias: d };
  if (d <= aviso) return { cls: 'amarillo', txt: `Vence en ${d} día${d === 1 ? '' : 's'}`, det: fmt(fechaEntrega), dias: d };
  return { cls: 'verde', txt: `En plazo · faltan ${d} días`, det: fmt(fechaEntrega), dias: d };
}
const fmt = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '—');
const PUNTO = { verde: '🟢', amarillo: '🟡', rojo: '🔴', ok: '✅', tarde: '⚠️', sin: '⚪' };
export const puntoEntrega = (e) => PUNTO[e.cls] || '⚪';
export function chipEntrega(e, corto = false) {
  return `<span class="ent ent-${e.cls}" title="${e.txt}${e.det ? ' · ' + e.det : ''}">${PUNTO[e.cls]} ${corto && e.det && !['ok', 'tarde'].includes(e.cls) ? e.det : e.txt}</span>`;
}

/** Modal para programar / reprogramar la entrega. Devuelve true si se guardó. */
export function programarEntrega({ sb, $modal, s, prog, cot, gIng, esc }) {
  return new Promise(async (resolve) => {
    const fer = await feriados(sb);
    const plazoTxt = cot?.condiciones?.plazo_entrega || '';
    const lp = leerPlazo(plazoTxt);
    const fechasBase = {
      OC: s.fecha_oc_cliente ? String(s.fecha_oc_cliente).slice(0, 10) : '',
      INGRESO: gIng?.fecha ? String(gIng.fecha).slice(0, 10) : '',
      INICIO: s.fecha_inicio ? String(s.fecha_inicio).slice(0, 10) : '',
      PAGO: '', OTRA: ''
    };
    const ini = prog || {
      origen: lp && s.numero_cotizacion ? 'COTIZACION' : 'MANUAL',
      base: lp?.base || (fechasBase.OC ? 'OC' : fechasBase.INGRESO ? 'INGRESO' : 'INICIO'),
      plazo_dias: lp?.dias ?? '', habiles: !!lp?.habiles, detalle: '', aviso_dias: 3
    };
    const baseIni = ini.base_fecha ? String(ini.base_fecha).slice(0, 10) : fechasBase[ini.base] || '';
    const hist = (await sb.from('proyecto_entrega_cambios').select('*').eq('proyecto_id', s.id).order('created_at', { ascending: false })).data || [];
    const anterior = s.fecha_entrega ? String(s.fecha_entrega).slice(0, 10) : '';
    $modal.innerHTML = `<div class="ov"><form class="modal" novalidate style="max-width:640px">
      <header><h2>📅 Fecha de entrega · <span class="mono">${esc(s.numero_orden_trabajo || '')}</span></h2><button type="button" class="link" data-x>✕</button></header>
      <div class="body">
        ${plazoTxt ? `<div class="small" style="margin-bottom:8px">Plazo en la cotización <b class="mono">${esc(s.numero_cotizacion)}</b>: <b>“${esc(plazoTxt)}”</b>${lp ? ` → ${lp.dias} día${lp.dias === 1 ? '' : 's'} ${lp.habiles ? 'hábiles' : 'calendario'}${lp.base ? ', desde ' + BASE[lp.base] : ''}` : ' (no se pudo leer un número de días)'}</div>` : (s.numero_cotizacion ? '<div class="small" style="margin-bottom:8px">La cotización no indica plazo de entrega.</div>' : '')}
        <div class="fgrid">
          <label class="f full"><span>¿De dónde sale la fecha?</span><select name="origen">${Object.entries(ORIGEN).map(([k, l]) => `<option value="${k}" ${ini.origen === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <div class="full calc">
            <div class="fgrid">
              <label class="f"><span>Plazo (días)</span><input name="plazo" type="number" min="0" value="${esc(ini.plazo_dias ?? '')}"></label>
              <label class="f"><span>Tipo de días</span><select name="habiles"><option value="0" ${!ini.habiles ? 'selected' : ''}>Calendario</option><option value="1" ${ini.habiles ? 'selected' : ''}>Hábiles (sin sáb., dom. ni feriados)</option></select></label>
              <label class="f"><span>Contar desde</span><select name="base">${Object.entries(BASE).map(([k, l]) => `<option value="${k}" ${ini.base === k ? 'selected' : ''}>${l[0].toUpperCase() + l.slice(1)}</option>`).join('')}</select></label>
              <label class="f"><span>Fecha de inicio del conteo</span><input name="base_fecha" type="date" value="${esc(baseIni)}"></label>
            </div>
          </div>
          <label class="f"><span>Fecha de entrega comprometida *</span><input name="fecha" type="date" value="${esc(anterior)}"></label>
          <label class="f"><span>Avisar con (días de anticipación)</span><input name="aviso" type="number" min="0" value="${esc(ini.aviso_dias ?? 3)}"></label>
          <label class="f full"><span>Detalle / sustento (opcional)</span><input name="detalle" value="${esc(ini.detalle || '')}" placeholder="Ej.: correo del cliente del 10/12, OC indica entrega 20/12, plazo desde el pago…"></label>
          <label class="f full motivo" ${anterior ? '' : 'hidden'}><span>Motivo del cambio de fecha *</span><input name="motivo" placeholder="Ej.: cliente pidió adelantar · demora de repuesto · reprogramado por el cliente"></label>
        </div>
        <div class="small" id="calc-msg" style="margin-top:6px"></div>
        ${hist.length ? `<div class="small" style="margin-top:10px"><b>Historial de cambios</b>${hist.map((h) => `<div>${fmt(h.created_at)} · ${fmt(h.fecha_anterior)} → <b>${fmt(h.fecha_nueva)}</b> · ${esc(ORIGEN[h.origen] || h.origen || '')}${h.motivo ? ' · ' + esc(h.motivo) : ''}${h.usuario ? ' · ' + esc(h.usuario) : ''}</div>`).join('')}</div>` : ''}
        <div class="err" hidden></div>
      </div>
      <footer>${prog ? '<button type="button" class="danger" data-del style="margin-right:auto">Quitar fecha</button>' : ''}<button type="button" data-x>Cancelar</button><button class="pri" type="submit">Guardar</button></footer>
    </form></div>`;
    const form = $modal.querySelector('form'), f = form.elements;
    const close = (v) => { $modal.innerHTML = ''; resolve(v); };
    $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => close(false)));
    const recalc = (cambioBase = false) => {
      const o = f.origen.value, usaCalc = o === 'COTIZACION' || o === 'CLIENTE';
      form.querySelector('.calc').hidden = !usaCalc;
      if (cambioBase && fechasBase[f.base.value]) f.base_fecha.value = fechasBase[f.base.value];
      const msg = form.querySelector('#calc-msg');
      if (usaCalc && f.plazo.value !== '' && f.base_fecha.value) {
        const r = sumarDias(f.base_fecha.value, Number(f.plazo.value), f.habiles.value === '1', fer);
        f.fecha.value = r;
        msg.innerHTML = `Cálculo: ${fmt(f.base_fecha.value)} + ${f.plazo.value} días ${f.habiles.value === '1' ? 'hábiles' : 'calendario'} = <b>${fmt(r)}</b>`;
      } else if (usaCalc && !f.base_fecha.value) msg.textContent = `Falta la fecha desde la que se cuenta (${BASE[f.base.value]}).`;
      else msg.textContent = o === 'OC_CLIENTE' ? 'Escribe la fecha de entrega que indica la OC del cliente.' : '';
      form.querySelector('.motivo').hidden = !(anterior && f.fecha.value && f.fecha.value !== anterior);
    };
    f.origen.onchange = () => recalc(); f.plazo.oninput = () => recalc(); f.habiles.onchange = () => recalc();
    f.base.onchange = () => recalc(true); f.base_fecha.onchange = () => recalc(); f.fecha.onchange = () => recalc();
    recalc();
    const err = (m) => { const e = form.querySelector('.err'); e.hidden = false; e.textContent = m; };
    const del = form.querySelector('[data-del]');
    if (del) del.onclick = async () => {
      const motivo = prompt('Motivo para quitar la fecha de entrega:');
      if (!motivo) return;
      await sb.from('proyecto_entrega_cambios').insert({ proyecto_id: s.id, fecha_anterior: anterior || null, fecha_nueva: null, origen: prog.origen, motivo });
      await sb.from('proyecto_entrega').delete().eq('proyecto_id', s.id);
      const { error } = await sb.from('proyectos').update({ fecha_entrega: null }).eq('id', s.id);
      if (error) return err(error.message);
      close(true);
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const fecha = f.fecha.value, o = f.origen.value, usaCalc = o === 'COTIZACION' || o === 'CLIENTE';
      if (!fecha) return err('Indica la fecha de entrega.');
      const motivo = f.motivo.value.trim();
      if (anterior && fecha !== anterior && !motivo) return err('Indica el motivo del cambio de fecha.');
      const btn = form.querySelector('[type=submit]'); btn.disabled = true; btn.textContent = 'Guardando…';
      try {
        const reg = { proyecto_id: s.id, origen: o, base: usaCalc ? f.base.value : null, base_fecha: usaCalc ? f.base_fecha.value || null : null,
          plazo_dias: usaCalc && f.plazo.value !== '' ? Number(f.plazo.value) : null, habiles: usaCalc && f.habiles.value === '1',
          plazo_texto: plazoTxt || null, detalle: f.detalle.value.trim() || null, aviso_dias: Number(f.aviso.value || 3), updated_at: new Date().toISOString() };
        let r = await sb.from('proyecto_entrega').upsert(reg, { onConflict: 'proyecto_id' }); if (r.error) throw r.error;
        r = await sb.from('proyectos').update({ fecha_entrega: fecha }).eq('id', s.id); if (r.error) throw r.error;
        if (fecha !== anterior) {
          r = await sb.from('proyecto_entrega_cambios').insert({ proyecto_id: s.id, fecha_anterior: anterior || null, fecha_nueva: fecha, origen: o, motivo: motivo || (anterior ? null : 'Programación inicial') });
          if (r.error) throw r.error;
        }
        close(true);
      } catch (x) { err(x.message || String(x)); btn.disabled = false; btn.textContent = 'Guardar'; }
    };
  });
}
