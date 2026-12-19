/**
 * Regressions from the 1.3.3 code sweep (REACTIVE-4). One test per fault, each
 * named for what a user would have seen.
 */
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
    applyBindings, compile, computed, effect, flushSync, observable, renderTemplate
} from './index.js';

const macrotask = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => vi.restoreAllMocks());

describe('string renderer', () => {
    it('does not read a partial\'s output as template', () => {
        const out = renderTemplate(
            '{{> row}}',
            {name: '{{{bio}}} {{bio}}', bio: '<img src=x onerror=alert(1)>'},
            {partials: {row: '<p>{{name}}</p>'}}
        );
        expect(out).toBe('<p>{{{bio}}} {{bio}}</p>');
    });

    it('does not read triple-stache output as template', () => {
        expect(renderTemplate('{{{html}}}', {html: '{{secret}}', secret: 'S3CRET'})).toBe('{{secret}}');
    });

    it('still renders comments, partials, triples and escapes in one chunk', () => {
        const out = renderTemplate(
            '{{! note }}{{> p}}|{{{raw}}}|{{raw}}',
            {raw: '<b>', n: 1},
            {partials: {p: '{{n}}'}}
        );
        expect(out).toBe('1|<b>|&lt;b&gt;');
    });

    it('stops a partial that includes itself', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(renderTemplate('{{> loop}}', {}, {partials: {loop: 'x{{> loop}}'}})).toBe('x'.repeat(32));
        expect(warn).toHaveBeenCalled();
    });

    it('refuses blocked keys on a plain path as it does in an expression', () => {
        expect(renderTemplate('{{constructor.name}}|{{a.__proto__}}', {a: {}})).toBe('|');
    });
});

describe('graph', () => {
    it('stops an effect that keeps writing what it reads', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const n = observable(0);
        let runs = 0;
        const loop = effect(() => {
            runs++;
            if (runs < 5000) n.value = n.value + 1;
        });

        await macrotask();
        loop.dispose();

        expect(runs).toBeLessThan(200);
        expect(warn.mock.calls.some(([m]) => String(m).includes('flushes in a row'))).toBe(true);
    });

    it('leaves an ordinary chain of follow-up flushes alone', async () => {
        const a = observable(0);
        const b = observable(0);
        effect(() => { if (a.value < 50) b.value = a.value + 1; });
        effect(() => { a.value = b.value; });
        await macrotask();
        expect(a.peek()).toBe(50);
    });

    it('calls a computed\'s onNotify once per change, with the settled value', () => {
        const a = observable(1);
        const onNotify = vi.fn();
        const double = computed(() => a.value * 2, {onNotify});
        double.get();

        a.value = 2;
        flushSync();
        expect(onNotify).toHaveBeenCalledTimes(1);
        expect(onNotify.mock.calls[0][0]).toBe(4);

        a.value = 2;
        flushSync();
        expect(onNotify).toHaveBeenCalledTimes(1);
    });

    it('lets go of a computed nothing reads, and picks it up again on the next read', () => {
        const a = observable(1);
        const c = computed(() => a.value + 1);
        expect(c.get()).toBe(2);

        a.value = 2;
        flushSync();
        expect(c.deps.size).toBe(0);

        expect(c.get()).toBe(3);
        expect(c.deps.size).toBe(1);
    });

    it('keeps a computed live when it was read between the write and the flush', () => {
        const s = observable(1);
        const a = computed(() => s.value * 10);
        a.get();
        s.value = 2;
        expect(a.get()).toBe(20);
        flushSync();
        s.value = 3;
        flushSync();
        expect(a.get()).toBe(30);
    });

    it('still runs the effects when an onNotify throws', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const s = observable(1);
        const a = computed(() => s.value, {onNotify: () => { throw new Error('boom'); }});
        a.get();
        const seen = [];
        effect(() => seen.push(s.value));
        s.value = 2;
        flushSync();
        expect(seen).toEqual([1, 2]);
    });

    it('runs a computed once per flush even when a dependent pulls it first', () => {
        const a = observable(1);
        let runs = 0;
        const b = computed(() => { runs++; return a.value + 1; });
        const d = computed(() => a.value + b.get());
        const seen = [];
        effect(() => seen.push(d.get()));
        effect(() => seen.push(`b${b.get()}`));

        runs = 0;
        a.value = 2;
        flushSync();

        expect(runs).toBe(1);
        expect(seen.slice(2)).toEqual([5, 'b3']);
    });

    it('does not re-subscribe an effect that disposed itself mid-run', () => {
        const a = observable(1);
        const b = observable(1);
        const self = effect(() => {
            if (a.value > 1) {
                self.dispose();
                return b.value;
            }
            return 0;
        });
        a.value = 2;
        flushSync();
        expect(self.deps.size).toBe(0);
    });
});

describe('bindings', () => {
    it('lets "1.05" be typed into a number input bound with data-model', () => {
        const host = document.createElement('div');
        host.innerHTML = '<input type="number" step="0.01" data-model="price.value">';
        const price = observable(null);
        applyBindings({price}, host);
        const input = host.querySelector('input');

        input.value = '1.0';
        input.dispatchEvent(new Event('input'));
        flushSync();
        expect(input.value).toBe('1.0');
        expect(price.peek()).toBe(1);

        price.value = 2.5;
        flushSync();
        expect(input.value).toBe('2.5');

        price.value = null;
        flushSync();
        expect(input.value).toBe('');
    });

    it('takes an object or an array for data-bind-class', () => {
        const host = document.createElement('div');
        host.innerHTML = '<i class="keep" data-bind-class="{active: on.value, \'a b\': true, off: false}"></i>'
            + '<b data-bind-class="[\'x\', on.value && \'y\']"></b>';
        const on = observable(true);
        applyBindings({on}, host);
        expect(host.querySelector('i').className).toBe('keep active a b');
        expect(host.querySelector('b').className).toBe('x y');

        on.value = false;
        flushSync();
        expect(host.querySelector('i').className).toBe('keep a b');
        expect(host.querySelector('b').className).toBe('x');
    });

    it('decodes an author\'s own entities in a bound attribute', () => {
        const host = document.createElement('div');
        const name = observable('Bob & <Al>');
        compile('<p title="Caf&eacute; &copy; &#233; {{name.value}}" lang="&notit;">x</p>', {name}, host, undefined, {reactive: true});
        flushSync();
        expect(host.querySelector('p').getAttribute('title')).toBe('Café © é Bob & <Al>');

        expect(host.querySelector('p').getAttribute('lang')).toBe('&notit;');

        name.value = '&eacute;';
        flushSync();
        expect(host.querySelector('p').getAttribute('title')).toBe('Café © é &eacute;');
    });
});

describe('compiled text in awkward places', () => {
    it('binds an interpolation that is the whole of a textarea or option', () => {
        const host = document.createElement('div');
        const note = observable('hello');
        compile(
            '<textarea>{{note.value}}</textarea><select><option value="1"> {{note.value}} </option></select>',
            {note}, host, undefined, {reactive: true}
        );
        flushSync();
        expect(host.querySelector('textarea').value).toBe('hello');
        expect(host.querySelector('option').textContent).toBe('hello');
        expect(host.innerHTML).not.toContain('span');

        note.value = 'changed';
        flushSync();
        expect(host.querySelector('textarea').textContent).toBe('changed');
        expect(host.querySelector('option').textContent).toBe('changed');

        host.querySelector('textarea').value = 'typed';
        note.value = 'again';
        flushSync();
        expect(host.querySelector('textarea').value).toBe('again');
    });

    it('finds the host element past non-ASCII text and a ">" in an attribute', () => {
        const host = document.createElement('div');
        const note = observable('a');
        compile(
            '<p>\u0130\u0130\u0130</p><textarea placeholder="x > y">{{note.value}}</textarea>',
            {note}, host, undefined, {reactive: true}
        );
        flushSync();
        note.value = 'b';
        flushSync();
        expect(host.querySelector('textarea').value).toBe('b');
        expect(host.querySelector('textarea').getAttribute('placeholder')).toBe('x > y');
    });

    it('warns rather than corrupting mixed text in a text-only element', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const host = document.createElement('div');
        compile('<textarea>Dear {{who}},</textarea>', {who: 'Al'}, host);
        expect(host.querySelector('textarea').value).toBe('Dear Al,');
        expect(warn.mock.calls.some(([m]) => String(m).includes('<textarea>'))).toBe(true);
    });

    it('binds text that follows a bare "<"', () => {
        const host = document.createElement('div');
        const n = observable(1);
        compile('<p>a < b {{n.value}}</p>', {n}, host, undefined, {reactive: true});
        flushSync();
        n.value = 2;
        flushSync();
        expect(host.querySelector('p').textContent).toBe('a < b 2');
    });
});
