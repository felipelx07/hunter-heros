/**
 * dom.js — helpers de DOM sem framework.
 *
 * Regra do HUD: nós são criados uma vez na montagem; durante o frame só se
 * escreve `textContent`, `style` de barra e `classList`. Nada de innerHTML com
 * dado do sim.
 */

/**
 * Cria um elemento.
 * @param {string} tag
 * @param {Record<string, any>|null} [props] class, text, attrs, style, on
 * @param {Array<Node|string|null|undefined>} [children]
 */
export function el(tag, props = null, children = []) {
  const node = document.createElement(tag);
  if (props) {
    if (props.class) node.className = props.class;
    if (props.text != null) node.textContent = String(props.text);
    if (props.title) node.title = props.title;
    if (props.attrs) {
      for (const [k, v] of Object.entries(props.attrs)) {
        if (v != null) node.setAttribute(k, String(v));
      }
    }
    if (props.style) {
      for (const [k, v] of Object.entries(props.style)) node.style.setProperty(k, String(v));
    }
    if (props.on) {
      for (const [type, handler] of Object.entries(props.on)) {
        if (typeof handler === 'function') node.addEventListener(type, handler);
      }
    }
    if (props.ref) props.ref(node);
  }
  for (const child of children) {
    if (child == null) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

/** Escreve texto só quando mudou (evita reflow e repaint à toa). */
export function setText(node, value) {
  if (!node) return false;
  const next = value == null ? '' : String(value);
  if (node.textContent === next) return false;
  node.textContent = next;
  return true;
}

/** Liga/desliga uma classe só quando mudou. */
export function setClass(node, name, on) {
  if (!node) return false;
  const has = node.classList.contains(name);
  if (has === !!on) return false;
  node.classList.toggle(name, !!on);
  return true;
}

/** Liga/desliga um atributo booleano só quando mudou. */
export function setFlag(node, name, on) {
  if (!node) return false;
  if (!!on === (node.getAttribute(name) != null)) return false;
  if (on) node.setAttribute(name, '');
  else node.removeAttribute(name);
  return true;
}

/** Largura de barra em porcentagem, arredondada para 0,1%. */
export function setBar(node, ratio) {
  if (!node) return;
  const r = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const pct = `${(r * 100).toFixed(1)}%`;
  if (node.style.getPropertyValue('--bar') !== pct) node.style.setProperty('--bar', pct);
}

/** Remove todos os filhos sem innerHTML. */
export function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** Cria uma lista fixa de nós (pool) uma vez. */
export function pool(host, count, factory) {
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const row = factory(i);
    host.append(row);
    rows.push(row);
  }
  return rows;
}

/** Botão de menu com rótulo e variante. */
export function button(label, { variant = 'ghost', onClick, hint, disabled } = {}) {
  return el(
    'button',
    {
      class: `btn btn--${variant}`,
      attrs: { type: 'button', disabled: disabled ? '' : null },
      on: onClick ? { click: onClick } : null,
    },
    [
      el('span', { class: 'btn__label', text: label }),
      hint ? el('span', { class: 'btn__hint', text: hint }) : null,
    ],
  );
}

/** Frase com pedaços coloridos: [{text, tone}] → fragmento. */
export function richText(parts) {
  const frag = document.createDocumentFragment();
  for (const part of parts) {
    if (!part || part.text == null) continue;
    frag.append(el('span', { class: `tone tone--${part.tone ?? 'plain'}`, text: part.text }));
  }
  return frag;
}
