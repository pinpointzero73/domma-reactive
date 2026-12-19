/**
 * Entity decoding for attribute values - shared by the compiler (expression attributes) and the attr
 * handler (placeholders in ordinary attributes, written with setAttribute). Leaf module: no imports.
 *
 * @module domma-reactive/entities
 */

/**
 * The entities a serialiser can put into an attribute value, and their text.
 *
 * `&amp;` is in the same alternation as the rest rather than applied afterwards,
 * because ONE pass is what makes the order safe: scanning left to right, the
 * `&amp;` in `&amp;lt;` is consumed and the scan resumes after it, so the
 * remaining `lt;` is plain text and the result is the literal `&lt;`. Decoding
 * in two passes - entities, then `&amp;` - would turn it into `<`, which is the
 * classic double-decode and a real bug in a template compiler.
 */
const ENTITY = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|[A-Za-z][A-Za-z0-9]*);/g;
const ENTITY_TEXT = new Map(Object.entries({
    '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'",
    '&#39;': "'", '&#x27;': "'", '&nbsp;': ' ', '&amp;': '&',
    '&#47;': '/', '&#x2F;': '/', '&#x2f;': '/', '&#96;': '`', '&#x60;': '`'
}));

/**
 * One entity to its text. The short table above covers what a serialiser
 * writes; anything else (`&eacute;`, `&copy;`, `&#233;`) is an author's own, and
 * left undecoded it reached setAttribute as the literal text "&eacute;".
 *
 * It is resolved by the document's own parser, one entity at a time, and
 * remembered. With no document (a string render under Node) a numeric entity
 * is still decoded and a named one is left exactly as written.
 */
function decodeEntity(match, decimal, hex) {
    const known = ENTITY_TEXT.get(match);
    if (known !== undefined) return known;

    let text = match;
    if (typeof document !== 'undefined') {
        const scratch = document.createElement('textarea');
        scratch.innerHTML = match;
        // One entity is one or two characters. Longer means the parser took a
        // legacy prefix (`&notit;` as `¬` + "it;"), which an attribute does not.
        if (scratch.value.length <= 2) text = scratch.value;
    } else if (decimal !== undefined || hex !== undefined) {
        const code = decimal !== undefined ? Number(decimal) : parseInt(hex, 16);
        if (code > 0 && code <= 0x10FFFF && (code < 0xD800 || code > 0xDFFF)) text = String.fromCodePoint(code);
    }

    ENTITY_TEXT.set(match, text);
    return text;
}

/**
 * An attribute value, as the DOM would have given it to getAttribute().
 *
 * An HTML attribute value is entity-encoded text, so `data-bind-class="a &amp;&amp;
 * b"` and `data-bind-class="a && b"` are the same attribute and a browser hands
 * both to getAttribute() as `a && b`. This compiler reads attributes out of a
 * STRING and so has to do that decoding itself; without it the two spellings
 * behave differently, which is the one thing HTML says they cannot.
 *
 * It is not a corner case reached only by typing an entity on purpose.
 * Serialising DOM back to HTML escapes every `&` it writes, and `el.innerHTML`
 * is exactly how applyBindings captures a `data-each` body - so an ordinary
 * `data-bind-class="done && 'struck'"`, the documented idiom, came back out as
 * `&amp;&amp;` and failed to parse, with no entity anywhere in the author's page.
 *
 * Applied ONLY to values that are parsed as expressions. An ordinary attribute's
 * value is written back into the annotated template, where `&amp;` is correct
 * markup and `&quot;` inside a double-quoted value is load-bearing.
 */
export function decodeAttribute(value) {
    return value.includes('&') ? value.replace(ENTITY, decodeEntity) : value;
}

