/* GadgetScanner: lee la salida de cualquier buscador de gadgets, la deja toda en
   la misma forma y la filtra. Aqui no hay nada de pantalla, solo el parser, la
   normalizacion y las situaciones, para poder probarlo fuera del navegador. */

/* ------------------------------------------------------------ registros */

/* Cada registro con su familia y su ancho. La familia es lo que importa para
   saber si una instruccion machaca un registro: escribir en al ya estropea eax. */
const REGS = new Map();
function familia(fam, nombres) {
    const anchos = [64, 32, 16, 8, 8];
    nombres.forEach((n, i) => { if (n) REGS.set(n, { fam, bits: anchos[i] }); });
}
familia('a', ['rax', 'eax', 'ax', 'al', 'ah']);
familia('b', ['rbx', 'ebx', 'bx', 'bl', 'bh']);
familia('c', ['rcx', 'ecx', 'cx', 'cl', 'ch']);
familia('d', ['rdx', 'edx', 'dx', 'dl', 'dh']);
familia('si', ['rsi', 'esi', 'si', 'sil']);
familia('di', ['rdi', 'edi', 'di', 'dil']);
familia('bp', ['rbp', 'ebp', 'bp', 'bpl']);
familia('sp', ['rsp', 'esp', 'sp', 'spl']);
familia('ip', ['rip', 'eip', 'ip']);
for (let i = 8; i <= 15; i++) familia(`r${i}`, [`r${i}`, `r${i}d`, `r${i}w`, `r${i}b`]);

export const REGS32 = ['eax', 'ebx', 'ecx', 'edx', 'esi', 'edi', 'ebp', 'esp'];
export const REGS64 = ['rax', 'rbx', 'rcx', 'rdx', 'rsi', 'rdi', 'rbp', 'rsp',
    'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15'];

const reg = s => REGS.get(s);
const fam = s => (REGS.get(s) || {}).fam;

/* Los registros de 64 bits que delatan una salida de x64 */
const SOLO64 = /\b(r[abcd]x|r[sd]i|r[sb]p|rip|r(?:8|9|1[0-5])[dwb]?)\b/;

/* --------------------------------------------------------- normalizacion */

const TAMANOS = 'byte|word|dword|qword|tbyte|fword|oword|xmmword|ymmword|zmmword';
const RE_TAM_SIN_PTR = new RegExp(`\\b(${TAMANOS})\\s+(?!ptr\\b)(?=[a-z]{2}:|\\[)`, 'g');
const RE_PTR = new RegExp(`\\b(?:${TAMANOS}) ptr `, 'g');

const ALIAS = { retn: 'ret', pushal: 'pushad', popal: 'popad', pushfl: 'pushfd', popfl: 'popfd' };

/* Un numero suelto a la forma 0x sin ceros delante. monaHex dice si los digitos
   pelados son hex, que es como escriben Immunity y mona ("ADD ESP,10" es 0x10).
   El resto de herramientas salen de capstone, que solo escribe en decimal los
   menores de 10, y ahi da igual. */
function numero(tok, monaHex) {
    let m;
    if ((m = /^0x([0-9a-f]+)$/.exec(tok))) return '0x' + (m[1].replace(/^0+(?=.)/, ''));
    if ((m = /^([0-9][0-9a-f]*)h$/.exec(tok))) return '0x' + parseInt(m[1], 16).toString(16);
    if (/^[0-9]+$/.test(tok)) return '0x' + parseInt(tok, monaHex ? 16 : 10).toString(16);
    if (/^[0-9][0-9a-f]*$/.test(tok)) return '0x' + parseInt(tok, 16).toString(16);
    return tok;
}

/* Un operando: numeros a 0x, corchetes sin espacios, sin el segmento por
   defecto (ds: y ss: no dicen nada, fs: y gs: si) y el tamano siempre con ptr. */
function operando(op, monaHex) {
    let s = op.trim().replace(/\s+/g, ' ');
    s = s.replace(/\b(ds|ss|es|cs):(?=\[)/g, '');
    s = s.replace(/\b(ds|ss|es|cs):([0-9])/g, '$2');
    s = s.replace(RE_TAM_SIN_PTR, '$1 ptr ');
    s = s.replace(/\[([^\]]*)\]/g, (m, dentro) => '[' + dentro.replace(/\s+/g, '') + ']');
    s = s.replace(/[0-9a-z_]+/g, t => numero(t, monaHex));
    s = s.replace(/\+-/g, '-').replace(/\+0x0\]/g, ']');
    return s;
}

/* Parte los operandos por las comas de fuera de los corchetes */
function partirOps(s) {
    const out = [];
    let prof = 0, cur = '';
    for (const c of s) {
        if (c === '[' || c === '(') prof++;
        if (c === ']' || c === ')') prof--;
        if (c === ',' && prof === 0) { out.push(cur); cur = ''; continue; }
        cur += c;
    }
    if (cur.trim()) out.push(cur);
    return out;
}

const PREFIJOS = new Set(['rep', 'repe', 'repz', 'repne', 'repnz', 'lock', 'bnd', 'notrack']);

/* Una instruccion de texto a {mn, ops, txt}. Devuelve null si no tiene pinta de
   instruccion, que es lo que deja fuera cabeceras y columnas de otras cosas. */
/* Las mismas instrucciones se repiten miles de veces en una salida grande, asi
   que cada texto se parsea una vez. El objeto se comparte entre gadgets y no se
   toca despues. */
let CACHE = new Map();

export function instruccion(texto, monaHex) {
    const ck = (monaHex ? '#' : '') + texto;
    let hit = CACHE.get(ck);
    if (hit === undefined) { hit = instruccionSinCache(texto, monaHex); CACHE.set(ck, hit); }
    return hit;
}

function instruccionSinCache(texto, monaHex) {
    let s = texto.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!s) return null;
    const pre = [];
    let m;
    while ((m = /^([a-z]+) (?=[a-z])/.exec(s)) && PREFIJOS.has(m[1])) { pre.push(m[1]); s = s.slice(m[0].length); }
    m = /^([a-z][a-z0-9]*)(?: (.*))?$/.exec(s);
    if (!m) return null;
    let mn = ALIAS[m[1]] || m[1];
    const ops = m[2] ? partirOps(m[2]).map(o => operando(o, monaHex)) : [];
    if (ops.some(o => !o)) return null;
    if (mn === 'ret' && ops.length === 1 && /^0x0$/.test(ops[0])) ops.length = 0;
    const mnTxt = pre.length ? `${pre.join(' ')} ${mn}` : mn;
    return { mn, pre, ops, txt: ops.length ? `${mnTxt} ${ops.join(', ')}` : mnTxt };
}

/* Tipo de un operando: registro, memoria o inmediato */
const esReg = o => REGS.has(o);
const esMem = o => o.includes('[');
const esImm = o => /^-?0x[0-9a-f]+$/.test(o);
const regsDe = o => (o.match(/[a-z][a-z0-9]*/g) || []).filter(esReg);

/* ----------------------------------------------------------------- parser */

const ANSI = /\x1b\[[0-9;]*[a-zA-Z]/g;
const RE_R2 = /^\s*0x([0-9a-f]+)\s+((?:[0-9a-f]{2})+)\s+([a-z].*)$/;
const RE_LINEA = /^\s*(?:0x([0-9a-f]+)|([0-9a-f]{8}|[0-9a-f]{16})(?=\s*[:|]))\b(.*)$/;

/* Lee una linea de cualquier herramienta y devuelve {addr, mod, ins, fmt} */
function linea(orig, modActual) {
    const raw = orig.toLowerCase();
    const m = RE_LINEA.exec(raw);
    if (!m) return null;
    const addr = (m[1] || m[2]).replace(/^0+(?=.)/, '');
    let resto = m[3];
    let fmt = 'texto';

    // mona: el modulo va entre ** [x.dll] ** o detras de las llaves de la pagina
    let mod = modActual;
    const mm = /\*\*\s*\[([^\]]+)\]\s*\*\*/.exec(orig) || /\}\s*\[([^\]]+)\]/.exec(orig);
    if (mm) mod = mm[1].trim();

    const mona = /#|\*\*|\{page_/.test(resto);
    if (mona) fmt = 'mona';
    else if (/\(\d+ found\)/.test(resto)) fmt = 'rp++';
    // el "Trying to open" de rp++ solo dice el modulo de las lineas de rp++
    if (fmt !== 'rp++' && !mm) mod = '';
    else if (/^\s*:\s*\(b?'?[0-9a-f]+'?\)/.test(resto)) fmt = 'peda';
    else if (/^ +:/.test(resto)) fmt = 'ROPgadget';
    else if (/^:.*;\s*$/.test(resto)) fmt = 'ropper';

    resto = resto
        .replace(/\(rva\s*:\s*0x[0-9a-f]+\)/, '')
        .replace(/\{pivot[^}]*\}\s*:?/, '')
        .replace(/\(\d+ found\)/, '')
        .replace(/\s\/\/\s*[0-9a-f]+\s*$/, '');
    const corte = resto.search(/\*\*|\|/);
    if (corte !== -1) resto = resto.slice(0, corte);
    resto = resto.replace(/^\s*:/, '').replace(/^\s*\(b?'?[0-9a-f]+'?\)/, '');

    const partes = resto.split(/[;#]/).map(p => p.trim()).filter(Boolean);
    if (!partes.length) return null;
    const ins = [];
    for (const p of partes) {
        const i = instruccion(p, mona);
        if (!i) return null;
        ins.push(i);
    }
    return { addr, mod, ins, fmt };
}

/* Lee el texto pegado entero. Devuelve los gadgets unicos, cada uno con todas
   sus direcciones, y lo que hace falta para pintarlos. */
export function parse(texto) {
    CACHE = new Map();
    const crudos = [];
    const formatos = new Map();
    const nota = f => formatos.set(f, (formatos.get(f) || 0) + 1);
    let modActual = '';

    // pwntools imprime Gadget(0x401033, ['pop rdi', 'ret'], ...)
    const orig = String(texto || '').replace(ANSI, '');
    const limpio = orig.toLowerCase();
    for (const m of limpio.matchAll(/gadget\(\s*0x([0-9a-f]+)\s*,\s*\[([^\]]*)\]/g)) {
        const ins = [...m[2].matchAll(/['"]([^'"]+)['"]/g)].map(x => instruccion(x[1], false));
        if (ins.length && ins.every(Boolean)) { crudos.push({ addr: m[1].replace(/^0+(?=.)/, ''), mod: '', ins }); nota('pwntools'); }
    }

    // radare2 /R: una instruccion por linea y un gadget por bloque
    let r2 = null;
    const cierraR2 = () => { if (r2 && r2.ins.length) { crudos.push(r2); nota('radare2'); } r2 = null; };

    for (const crudo of orig.split(/\r?\n|\r/)) {
        const raw = crudo.toLowerCase();
        const abre = /trying to open '([^']+)'/i.exec(crudo);
        if (abre) { cierraR2(); modActual = abre[1].split(/[\\/]/).pop(); continue; }

        const r = RE_R2.exec(raw);
        if (r) {
            const i = instruccion(r[3], false);
            if (i) {
                if (!r2) r2 = { addr: r[1].replace(/^0+(?=.)/, ''), mod: '', ins: [] };
                r2.ins.push(i);
                if (i.mn === 'ret') cierraR2();
                continue;
            }
        }
        cierraR2();

        const g = linea(crudo, modActual);
        if (g) { crudos.push(g); nota(g.fmt); }
    }
    cierraR2();

    // x64 si algun gadget usa registros de 64 bits o alguna direccion no cabe en 32
    const x64 = crudos.some(g => g.addr.length > 8 || g.ins.some(i => SOLO64.test(i.txt)));
    const ancho = x64 ? 16 : 8;

    const porTexto = new Map();
    const unicos = [];
    crudos.forEach((g, n) => {
        const txt = g.ins.map(i => i.txt).join(' ; ');
        const addr = g.addr.padStart(ancho, '0');
        let u = porTexto.get(txt);
        if (!u) {
            u = { txt, key: txt.replace(RE_PTR, ''), ins: g.ins, dirs: [], orden: n };
            porTexto.set(txt, u);
            unicos.push(u);
        }
        if (!u.dirs.some(d => d.addr === addr)) u.dirs.push({ addr, mod: g.mod || '' });
    });

    // lo mas corto primero: menos instrucciones y, a igualdad, menos texto
    unicos.sort((a, b) => a.ins.length - b.ins.length || a.txt.length - b.txt.length || a.orden - b.orden);

    const fmts = [...formatos.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
    return { gadgets: unicos, lineas: crudos.length, x64, bits: x64 ? 64 : 32, fmts };
}

/* ------------------------------------------------------------- bad chars */

export function parseBadBytes(str) {
    const set = new Set();
    for (const tok of String(str || '').split(/[\s,;{}]+/)) {
        if (!tok) continue;
        const n = parseInt(tok.replace(/^(0x|\\x)/i, ''), 16);
        if (!isNaN(n) && n >= 0 && n <= 0xff) set.add(n);
    }
    return set;
}

export function dirLimpia(addr, bad) {
    if (!bad.size) return true;
    for (let i = 0; i < addr.length; i += 2) if (bad.has(parseInt(addr.slice(i, i + 2), 16))) return false;
    return true;
}

/* -------------------------------------------------------------- escrituras */

const ESCRIBE_DEST = new Set(['pop', 'mov', 'movzx', 'movsx', 'movsxd', 'movabs', 'lea', 'xor', 'or', 'and',
    'add', 'sub', 'adc', 'sbb', 'inc', 'dec', 'neg', 'not', 'shl', 'shr', 'sar', 'sal', 'rol', 'ror', 'rcl', 'rcr',
    'bswap', 'bsf', 'bsr', 'popcnt', 'lzcnt', 'tzcnt', 'shld', 'shrd', 'andn']);

/* Las familias de registro que escribe una instruccion. Se calcula una vez y se
   queda colgado de la instruccion. */
function escribe(i) {
    if (!i.w) i.w = escribeSinCache(i);
    return i.w;
}

function escribeSinCache(i) {
    const f = new Set();
    const o0 = i.ops[0];
    if ((ESCRIBE_DEST.has(i.mn) || /^(cmov|set)/.test(i.mn) || (i.mn === 'imul' && i.ops.length > 1)) && esReg(o0)) f.add(fam(o0));
    if (i.mn === 'xchg' || i.mn === 'xadd') i.ops.filter(esReg).forEach(o => f.add(fam(o)));
    if (i.mn === 'popad' || i.mn === 'popa') ['a', 'b', 'c', 'd', 'si', 'di', 'bp'].forEach(x => f.add(x));
    if (i.mn === 'leave') { f.add('bp'); f.add('sp'); }
    if (['mul', 'div', 'idiv'].includes(i.mn) || (i.mn === 'imul' && i.ops.length === 1)) { f.add('a'); f.add('d'); }
    if (['cdq', 'cqo', 'cwd'].includes(i.mn)) f.add('d');
    if (['cwde', 'cdqe', 'cbw', 'xlat', 'xlatb', 'in', 'lahf'].includes(i.mn)) f.add('a');
    if (/^lods/.test(i.mn)) { f.add('a'); f.add('si'); }
    if (/^(stos|scas)/.test(i.mn)) f.add('di');
    if (/^(movs|cmps)/.test(i.mn) && !i.ops.length) { f.add('si'); f.add('di'); }
    if (i.pre.some(p => p.startsWith('rep')) || /^loop/.test(i.mn)) f.add('c');
    if (i.mn === 'rdtsc') { f.add('a'); f.add('d'); }
    if (i.mn === 'cpuid') ['a', 'b', 'c', 'd'].forEach(x => f.add(x));
    if (i.mn === 'syscall') { f.add('a'); f.add('c'); f.add('r11'); }
    return f;
}

const SALTO = /^(j[a-z]+|call|ret|retf|iret[dq]?|int|int3|into|syscall|sysenter|sysexit|sysret|loop[a-z]*)$/;

/* Que no haya un salto en medio y que acabe en ret */
function acabaEnRet(ins) {
    if (ins[ins.length - 1].mn !== 'ret') return false;
    for (let k = 0; k < ins.length - 1; k++) if (SALTO.test(ins[k].mn)) return false;
    return true;
}

/* Si algo despues de la posicion k vuelve a escribir la familia f */
function machacaDespues(ins, k, f, perdona) {
    for (let j = k + 1; j < ins.length; j++) {
        if (perdona && perdona(ins[j])) continue;
        if (escribe(ins[j]).has(f)) return true;
    }
    return false;
}

/* --------------------------------------------------------------- situaciones */

/* El registro objetivo. Con uno elegido, tiene que ser ese exacto. Con
   "cualquiera", uno de ancho completo y que no sea esp, que en estas
   situaciones casi nunca es lo que se busca. */
function objetivo(o, R, bits) {
    if (!esReg(o)) return false;
    if (R) return o === R;
    const r = reg(o);
    return r.bits === bits && r.fam !== 'sp' && r.fam !== 'ip';
}

/* El mismo registro en 32 bits, que en x64 pone a cero la parte alta */
function de32(R) {
    const r = reg(R);
    if (!r || r.bits !== 64) return null;
    for (const [n, v] of REGS) if (v.fam === r.fam && v.bits === 32) return n;
    return null;
}

const ARIT = new Set(['add', 'sub', 'adc', 'sbb', 'inc', 'dec', 'neg', 'not']);

/* Cada situacion recibe las instrucciones, el registro elegido (o null) y el
   ancho, y devuelve las posiciones de las instrucciones que la cumplen, o null.
   usaReg dice si el selector de registro le afecta. */
export const SITUACIONES = [
    {
        id: 'cargar', grupo: 'reg', usaReg: true,
        es: 'Cargar un valor de la pila', en: 'Load a value from the stack',
        f(ins, R, bits) {
            if (!acabaEnRet(ins)) return null;
            let empujados = 0;
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                if (/^push/.test(i.mn)) { empujados++; continue; }
                if (i.mn === 'pop' && empujados > 0) { empujados--; continue; }
                if (i.mn === 'pop' && objetivo(i.ops[0], R, bits) && !machacaDespues(ins, k, fam(i.ops[0]))) return [k];
            }
            return null;
        },
    },
    {
        id: 'copiar', grupo: 'reg', usaReg: true,
        es: 'Copiar otro registro', en: 'Copy another register',
        f(ins, R, bits) {
            if (!acabaEnRet(ins)) return null;
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                const [a, b] = i.ops;
                if (i.mn === 'mov' && objetivo(a, R, bits) && esReg(b) && fam(a) !== fam(b)
                    && !machacaDespues(ins, k, fam(a))) return [k];
                if (i.mn === 'xchg' && esReg(a) && esReg(b) && fam(a) !== fam(b) && fam(a) !== 'sp' && fam(b) !== 'sp') {
                    const dest = objetivo(a, R, bits) ? a : objetivo(b, R, bits) ? b : null;
                    if (dest && !machacaDespues(ins, k, fam(dest))) return [k];
                }
                if (i.mn === 'push' && esReg(a)) {
                    for (let j = k + 1; j < ins.length; j++) {
                        const p = ins[j];
                        if (p.mn === 'pop') {
                            if (objetivo(p.ops[0], R, bits) && fam(p.ops[0]) !== fam(a)
                                && !machacaDespues(ins, j, fam(p.ops[0]))) return [k, j];
                            break;
                        }
                        if (/^(push|pop)/.test(p.mn)) break;
                    }
                }
            }
            return null;
        },
    },
    {
        id: 'leer', grupo: 'reg', usaReg: true,
        es: 'Leer de memoria', en: 'Read from memory',
        f(ins, R, bits) {
            if (!acabaEnRet(ins)) return null;
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                if (/^mov(zx|sx|sxd)?$/.test(i.mn) && objetivo(i.ops[0], R, bits) && esMem(i.ops[1])
                    && !machacaDespues(ins, k, fam(i.ops[0]))) return [k];
            }
            return null;
        },
    },
    {
        id: 'cero', grupo: 'reg', usaReg: true,
        es: 'Ponerlo a cero', en: 'Zero it',
        f(ins, R, bits) {
            if (!acabaEnRet(ins)) return null;
            const R32 = R && de32(R);
            const vale = o => esReg(o) && (R ? (o === R || o === R32)
                : reg(o).bits >= 32 && reg(o).fam !== 'sp' && reg(o).fam !== 'ip');
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                const [a, b] = i.ops;
                if (!vale(a)) continue;
                const pone = ((i.mn === 'xor' || i.mn === 'sub') && a === b)
                    || ((i.mn === 'and' || i.mn === 'mov') && b === '0x0');
                if (pone && !machacaDespues(ins, k, fam(a))) return [k];
            }
            return null;
        },
    },
    {
        id: 'arit', grupo: 'reg', usaReg: true,
        es: 'Aritmética (add, sub, inc, dec, neg)', en: 'Arithmetic (add, sub, inc, dec, neg)',
        f(ins, R, bits) {
            if (!acabaEnRet(ins)) return null;
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                if (!ARIT.has(i.mn) || !objetivo(i.ops[0], R, bits)) continue;
                if (i.ops[1] && esMem(i.ops[1])) continue;
                const d = i.ops[0];
                const mismo = x => ARIT.has(x.mn) && x.ops[0] === d && !(x.ops[1] && esMem(x.ops[1]));
                if (machacaDespues(ins, k, fam(d), mismo)) continue;
                const claves = [];
                for (let j = k; j < ins.length; j++) if (mismo(ins[j])) claves.push(j);
                return claves;
            }
            return null;
        },
    },
    {
        id: 'www', grupo: 'mem', usaReg: true,
        es: 'Write-what-where: mov [r], r', en: 'Write-what-where: mov [r], r',
        f(ins, R) {
            if (!acabaEnRet(ins)) return null;
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                const [a, b] = i.ops;
                if (i.mn === 'mov' && esMem(a) && esReg(b)
                    && (!R || fam(b) === fam(R) || regsDe(a).some(x => fam(x) === fam(R)))) return [k];
            }
            return null;
        },
    },
    {
        id: 'sumamem', grupo: 'mem', usaReg: true,
        es: 'Sumar o restar en memoria', en: 'Add or subtract in memory',
        f(ins, R) {
            if (!acabaEnRet(ins)) return null;
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                const a = i.ops[0];
                if (ARIT.has(i.mn) && i.mn !== 'not' && i.mn !== 'neg' && a && esMem(a)
                    && (!R || fam(i.ops[1]) === fam(R) || regsDe(a).some(x => fam(x) === fam(R)))) return [k];
            }
            return null;
        },
    },
    {
        id: 'pivot', grupo: 'pila', usaReg: true,
        es: 'Stack pivot', en: 'Stack pivot',
        f(ins, R) {
            if (!acabaEnRet(ins)) return null;
            const fuente = o => esReg(o) && fam(o) !== 'sp' && (!R || fam(o) === fam(R));
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                const [a, b] = i.ops;
                const sp = o => fam(o) === 'sp' && reg(o).bits >= 32;
                if (i.mn === 'xchg' && ((sp(a) && fuente(b)) || (sp(b) && fuente(a)))) return [k];
                if (i.mn === 'mov' && sp(a) && fuente(b)) return [k];
                if (i.mn === 'lea' && sp(a) && regsDe(b).some(fuente)) return [k];
                if (i.mn === 'pop' && sp(a) && (!R || fam(R) === 'sp')) return [k];
                if (i.mn === 'leave' && (!R || fam(R) === 'bp')) return [k];
                if ((i.mn === 'add' || i.mn === 'sub') && sp(a) && (esImm(b) ? !R : fuente(b))) return [k];
            }
            return null;
        },
    },
    {
        id: 'guardaesp', grupo: 'pila', usaReg: true,
        es: 'Guardar esp en un registro', en: 'Save esp into a register',
        f(ins, R, bits) {
            if (!acabaEnRet(ins)) return null;
            const sp = o => esReg(o) && fam(o) === 'sp' && reg(o).bits === bits;
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                const [a, b] = i.ops;
                if (i.mn === 'mov' && objetivo(a, R, bits) && sp(b) && !machacaDespues(ins, k, fam(a))) return [k];
                if (i.mn === 'lea' && objetivo(a, R, bits) && esMem(b) && regsDe(b).some(sp)
                    && !machacaDespues(ins, k, fam(a))) return [k];
                if (i.mn === 'push' && sp(a)) {
                    const j = k + 1;
                    const p = ins[j];
                    if (p && p.mn === 'pop' && objetivo(p.ops[0], R, bits) && !machacaDespues(ins, j, fam(p.ops[0]))) return [k, j];
                }
            }
            return null;
        },
    },
    {
        id: 'saltar', grupo: 'pila', usaReg: true,
        es: 'Saltar a esp o a un registro', en: 'Jump to esp or a register',
        f(ins, R) {
            const n = ins.length - 1;
            for (let k = 0; k < n; k++) if (SALTO.test(ins[k].mn)) return null;
            const vale = o => esReg(o) && reg(o).bits >= 32 && fam(o) !== 'ip' && (!R || fam(o) === fam(R));
            const u = ins[n];
            if ((u.mn === 'jmp' || u.mn === 'call') && vale(u.ops[0])) return [n];
            if (u.mn === 'ret' && !u.ops.length && n > 0 && ins[n - 1].mn === 'push' && vale(ins[n - 1].ops[0])) return [n - 1, n];
            return null;
        },
    },
    {
        id: 'ret', grupo: 'pila', usaReg: false,
        es: 'Ret suelto (alinear la pila en x64)', en: 'Bare ret (align the stack on x64)',
        f(ins) {
            return ins.length === 1 && ins[0].mn === 'ret' && !ins[0].ops.length ? [0] : null;
        },
    },
    {
        id: 'syscall', grupo: 'llamada', usaReg: false,
        es: 'Syscall (syscall, int 0x80, sysenter)', en: 'Syscall (syscall, int 0x80, sysenter)',
        f(ins) {
            for (let k = 0; k < ins.length; k++) {
                const i = ins[k];
                if (i.mn === 'syscall' || i.mn === 'sysenter' || (i.mn === 'int' && /^0x(80|2e)$/.test(i.ops[0]))) return [k];
            }
            return null;
        },
    },
    {
        id: 'pushad', grupo: 'llamada', usaReg: false,
        es: 'pushad ; ret (VirtualProtect)', en: 'pushad ; ret (VirtualProtect)',
        f(ins) {
            if (!acabaEnRet(ins)) return null;
            for (let k = 0; k < ins.length; k++) if (ins[k].mn === 'pushad') return [k];
            return null;
        },
    },
];

export const GRUPOS = {
    reg: ['Meter algo en un registro', 'Put something in a register'],
    mem: ['Escribir en memoria', 'Write to memory'],
    pila: ['Pila', 'Stack'],
    llamada: ['Llamadas', 'Calls'],
};

/* ------------------------------------------------------------------ filtro */

/* La busqueda se lee con las mismas reglas que los gadgets, para que "pop eax;ret",
   "POP EAX ; RETN" y "pop eax ; ret" sean lo mismo. El tamano (dword ptr) se
   quita de los dos lados, asi "mov [ecx], eax" encuentra "mov dword ptr [ecx], eax". */
export function normalizaBusqueda(q) {
    let s = String(q || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!s) return '';
    s = s.replace(/\s*[;#]\s*/g, ' ; ').replace(/\s*,\s*/g, ', ');
    s = s.replace(/\bretn\b/g, 'ret').replace(/\bpushal\b/g, 'pushad').replace(/\bpopal\b/g, 'popad');
    s = s.replace(/\b(ds|ss):(?=\[)/g, '');
    s = s.replace(/\[([^\]]*)(\]|$)/g, (m, d, c) => '[' + d.replace(/\s+/g, '') + c);
    s = s.replace(/\b0x0+(?=[0-9a-f])/g, '0x');
    // un numero pelado se lee en hex, que es como se piensa en esto: "ret 4" es
    // "ret 0x4" y "add esp, 10" es 0x10. Un 0 suelto al final se deja, porque es
    // el principio de un 0x que todavia se esta escribiendo.
    s = s.replace(/(?<![\w])([0-9][0-9a-f]*)(?![\w])/g, (m, n, pos) =>
        (n === '0' && pos + 1 === s.length) ? n : '0x' + parseInt(n, 16).toString(16));
    s = s.replace(RE_PTR, '').replace(new RegExp(`\\b(?:${TAMANOS}) (?=\\[)`, 'g'), '');
    return s.replace(/^ ; /, '; ').replace(/ ; $/, ' ;');
}

/* Con /.../ es una regex sobre el texto tal cual. Devuelve la funcion de
   coincidencia, o null si la regex no compila. */
export function compilaBusqueda(q) {
    const raw = String(q || '').trim();
    const re = /^\/(.+)\/([a-z]*)$/.exec(raw);
    if (re) {
        try {
            let fl = re[2].replace(/[gy]/g, '');
            if (!fl.includes('i')) fl += 'i';
            const rx = new RegExp(re[1], fl);
            return { ok: true, regex: true, prueba: g => rx.test(g.txt), rx };
        } catch (e) {
            return { ok: false };
        }
    }
    const n = normalizaBusqueda(raw);
    if (!n) return { ok: true, vacia: true, prueba: () => true };
    return { ok: true, texto: n, prueba: g => g.key.includes(n) };
}

/* Los tramos del texto de un gadget que casan con la busqueda, en posiciones del
   texto que se pinta. La busqueda normal se hace sobre el texto sin "ptr", asi
   que las posiciones se traducen de vuelta. */
export function tramos(g, b) {
    if (!b || !b.ok || b.vacia) return [];
    const out = [];
    if (b.regex) {
        const rx = new RegExp(b.rx.source, b.rx.flags.includes('g') ? b.rx.flags : b.rx.flags + 'g');
        let m;
        while ((m = rx.exec(g.txt)) && out.length < 50) {
            if (!m[0].length) { rx.lastIndex++; continue; }
            out.push([m.index, m.index + m[0].length]);
        }
        return out;
    }
    const mapa = [];
    let key = '';
    const re = new RegExp(RE_PTR.source, 'g');
    let ult = 0, m;
    while ((m = re.exec(g.txt))) {
        for (let i = ult; i < m.index; i++) { mapa.push(i); key += g.txt[i]; }
        ult = m.index + m[0].length;
    }
    for (let i = ult; i < g.txt.length; i++) { mapa.push(i); key += g.txt[i]; }
    mapa.push(g.txt.length);
    let i = key.indexOf(b.texto);
    while (i !== -1 && out.length < 50) {
        out.push([mapa[i], mapa[i + b.texto.length - 1] + 1]);
        i = key.indexOf(b.texto, i + b.texto.length);
    }
    return out;
}
