import {
    parse, SITUACIONES, GRUPOS, REGS32, REGS64, compilaBusqueda, tramos, parseBadBytes, dirLimpia,
} from './gadgets.js';

const el = id => document.getElementById(id);

/* Los textos de pantalla en los dos idiomas. Cual toca lo dice el lang del
   <html>, que lo pone el generador segun de que version sea la pagina. */
const EN = document.documentElement.lang === 'en';
const t = (es, en) => (EN ? en : es);

const entrada = el('gadInput');
const fmtTag = el('fmtTag');
const qInput = el('q');
const sitSel = el('sit');
const regSel = el('reg');
const badInput = el('bad');
const cuenta = el('cuenta');
const lista = el('lista');
const alto = el('alto');

const FILA = 20;

let datos = parse('');
let elegida = [];      // por gadget, la direccion que pasa los bad chars, o -1
let claves = [];       // por gadget, las instrucciones que cumplen la situacion
let visibles = [];     // indices de los gadgets que se ven, ya en orden
let busqueda = compilaBusqueda('');

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ------------------------------------------------------------- selectores */

function rellenaSituaciones() {
    const partes = [`<option value="">${t('todas', 'all')}</option>`];
    for (const [g, [es, en]] of Object.entries(GRUPOS)) {
        partes.push(`<optgroup label="${escapeHtml(t(es, en))}">`);
        for (const s of SITUACIONES.filter(x => x.grupo === g)) {
            partes.push(`<option value="${s.id}">${escapeHtml(t(s.es, s.en))}</option>`);
        }
        partes.push('</optgroup>');
    }
    sitSel.innerHTML = partes.join('');
}

/* El selector de registro ensena los de 32 o los de 64 bits segun lo pegado, y
   solo se puede tocar con una situacion que lo use. */
function rellenaRegistros() {
    const regs = datos.x64 ? REGS64 : REGS32;
    const antes = regSel.value;
    regSel.innerHTML = `<option value="">${t('cualquiera', 'any')}</option>`
        + regs.map(r => `<option value="${r}">${r}</option>`).join('');
    regSel.value = regs.includes(antes) ? antes : '';
    const s = SITUACIONES.find(x => x.id === sitSel.value);
    regSel.disabled = !s || !s.usaReg;
}

/* ------------------------------------------------------------------ calculo */

function calculaBadChars() {
    const bad = parseBadBytes(badInput.value);
    elegida = datos.gadgets.map(g => g.dirs.findIndex(d => dirLimpia(d.addr, bad)));
}

function calculaSituacion() {
    const s = SITUACIONES.find(x => x.id === sitSel.value);
    const R = s && s.usaReg ? (regSel.value || null) : null;
    claves = s ? datos.gadgets.map(g => s.f(g.ins, R, datos.bits)) : [];
}

function filtra() {
    busqueda = compilaBusqueda(qInput.value);
    qInput.classList.toggle('invalid', !busqueda.ok);
    const conSit = !!sitSel.value;
    visibles = [];
    if (busqueda.ok) {
        const gs = datos.gadgets;
        for (let i = 0; i < gs.length; i++) {
            if (elegida[i] === -1) continue;
            if (conSit && !claves[i]) continue;
            if (!busqueda.prueba(gs[i])) continue;
            visibles.push(i);
        }
    }
    cuenta.textContent = `${visibles.length} / ${datos.gadgets.length}`;
    alto.style.height = `${Math.max(visibles.length, 1) * FILA}px`;
    lista.scrollTop = 0;
    pinta();
}

/* -------------------------------------------------------------------- filas */

/* El texto de un gadget a HTML. Cada caracter lleva su clase (mnemonico,
   inmediato o separador), si cae en una instruccion de la situacion y si cae en
   lo que se busca, y se pinta por tramos de caracteres iguales. */
function htmlGadget(g, clave) {
    const n = g.txt.length;
    const cls = new Uint8Array(n);
    const key = new Uint8Array(n);
    const hit = new Uint8Array(n);
    let pos = 0;
    g.ins.forEach((ins, k) => {
        const opsTxt = ins.ops.join(', ');
        const mnLen = ins.ops.length ? ins.txt.length - opsTxt.length - 1 : ins.txt.length;
        for (let j = 0; j < mnLen; j++) cls[pos + j] = 1;
        const base = pos + mnLen + 1;
        for (const m of opsTxt.matchAll(/-?0x[0-9a-f]+/g)) {
            for (let j = 0; j < m[0].length; j++) cls[base + m.index + j] = 2;
        }
        if (clave && clave.includes(k)) for (let j = 0; j < ins.txt.length; j++) key[pos + j] = 1;
        pos += ins.txt.length;
        if (k < g.ins.length - 1) { for (let j = 0; j < 3; j++) cls[pos + j] = 3; pos += 3; }
    });
    for (const [a, b] of tramos(g, busqueda)) for (let j = a; j < b && j < n; j++) hit[j] = 1;

    const CLS = ['', 'asm-mn', 'asm-imm', 'gs-sep'];
    let out = '';
    let i = 0;
    while (i < n) {
        let j = i + 1;
        while (j < n && cls[j] === cls[i] && key[j] === key[i] && hit[j] === hit[i]) j++;
        let trozo = escapeHtml(g.txt.slice(i, j));
        if (CLS[cls[i]]) trozo = `<span class="${CLS[cls[i]]}">${trozo}</span>`;
        if (hit[i]) trozo = `<mark>${trozo}</mark>`;
        if (key[i]) trozo = `<b class="gs-clave">${trozo}</b>`;
        out += trozo;
        i = j;
    }
    return out;
}

function pinta() {
    if (!datos.gadgets.length) {
        alto.innerHTML = `<div class="gs-fila gs-vacia" style="top:0"><span class="chunk-comment"># ${t(
            'pega la salida de ROPgadget, rp++, ropper, mona, radare2 o pwntools...',
            'paste the output of ROPgadget, rp++, ropper, mona, radare2 or pwntools...')}</span></div>`;
        return;
    }
    const desde = Math.max(0, Math.floor(lista.scrollTop / FILA) - 10);
    const hasta = Math.min(visibles.length, desde + Math.ceil(lista.clientHeight / FILA) + 20);
    const filas = [];
    for (let v = desde; v < hasta; v++) {
        const i = visibles[v];
        const g = datos.gadgets[i];
        const d = g.dirs[elegida[i]];
        const otras = g.dirs.length - 1;
        filas.push(`<div class="gs-fila${v % 2 ? ' impar' : ''}" style="top:${v * FILA}px" data-i="${i}" title="${escapeHtml(g.txt)}">`
            + `<span class="gs-dir">0x${d.addr}</span>`
            + `<span class="gs-ins">${htmlGadget(g, claves[i])}</span>`
            + (d.mod ? `<span class="gs-mod">${escapeHtml(d.mod)}</span>` : '')
            + (otras ? `<span class="chunk-tag tag-info" title="${t(`${otras} dirección(es) más con el mismo gadget`, `${otras} more address(es) with the same gadget`)}">+${otras}</span>` : '')
            + '</div>');
    }
    alto.innerHTML = filas.join('');
}

/* ----------------------------------------------------------------- entrada */

function leeEntrada() {
    datos = parse(entrada.value);
    if (datos.gadgets.length) {
        fmtTag.textContent = `${datos.fmts.join(' + ')} · ${datos.x64 ? 'x64' : 'x86'} · ${datos.gadgets.length} ${t('únicos', 'unique')}`;
        fmtTag.title = t(`${datos.lineas} gadgets leídos, ${datos.gadgets.length} sin repetir`,
            `${datos.lineas} gadgets read, ${datos.gadgets.length} without repeats`);
    } else {
        fmtTag.textContent = '-';
        fmtTag.removeAttribute('title');
    }
    rellenaRegistros();
    calculaBadChars();
    calculaSituacion();
    filtra();
}

/* ------------------------------------------------------------------ eventos */

async function copia(texto) {
    try {
        await navigator.clipboard.writeText(texto);
        return true;
    } catch (e) {
        const ta = document.createElement('textarea');
        ta.value = texto;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
        document.body.removeChild(ta);
        return ok;
    }
}

let espera = 0;
entrada.addEventListener('input', () => {
    clearTimeout(espera);
    espera = setTimeout(leeEntrada, 150);
});

qInput.addEventListener('input', filtra);
badInput.addEventListener('input', () => { calculaBadChars(); filtra(); });
sitSel.addEventListener('change', () => { rellenaRegistros(); calculaSituacion(); filtra(); });
regSel.addEventListener('change', () => { calculaSituacion(); filtra(); });

el('clearBtn').addEventListener('click', () => { entrada.value = ''; leeEntrada(); entrada.focus(); });

let pendiente = false;
lista.addEventListener('scroll', () => {
    if (pendiente) return;
    pendiente = true;
    requestAnimationFrame(() => { pendiente = false; pinta(); });
});
window.addEventListener('resize', pinta);

/* Un clic en la fila copia su direccion, y la direccion lo dice un momento */
lista.addEventListener('click', async ev => {
    const fila = ev.target.closest('.gs-fila[data-i]');
    if (!fila) return;
    const dir = fila.querySelector('.gs-dir');
    const addr = dir.textContent;
    if (addr.startsWith('0x') === false) return;
    const ok = await copia(addr);
    dir.textContent = ok ? t('copiado', 'copied') : 'error';
    dir.classList.add('gs-copiado');
    setTimeout(() => { dir.textContent = addr; dir.classList.remove('gs-copiado'); }, 700);
});

/* Ctrl+F y / van al buscador, porque la lista solo pinta las filas que se ven y
   el buscador del navegador no encontraria las demas. Un segundo Ctrl+F con el
   buscador ya enfocado se deja pasar al navegador. Escape lo vacia. */
document.addEventListener('keydown', ev => {
    const enCampo = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
    const ctrlF = (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f';
    if ((ctrlF && document.activeElement !== qInput) || (ev.key === '/' && !enCampo)) {
        ev.preventDefault();
        qInput.focus();
        qInput.select();
    }
});
qInput.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && qInput.value) { qInput.value = ''; filtra(); }
});

rellenaSituaciones();
leeEntrada();
