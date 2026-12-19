/**
 * Regressions from the 1.3.3 code sweep (REACTIVE-4). One test per fault, each
 * named for what a user would have seen.
 */
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
    DepMap, applyBindings, compile, computed, effect, evaluateExpression, flushSync, isReactive,
    observable, observableArray, registerComponent, renderTemplate, trackingProxy, unregisterComponent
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

    it('keeps mixed text in a textarea or option up to date', () => {
        const host = document.createElement('div');
        const who = observable('Al & <Bo>');
        compile(
            '<textarea>Dear {{who.value}}, &amp; {{n}} more</textarea>'
            + '<select><option value="1">{{n}} - {{who.value}}</option></select>',
            {who, n: 2}, host, undefined, {reactive: true}
        );
        flushSync();
        expect(host.querySelector('textarea').value).toBe('Dear Al & <Bo>, & 2 more');
        expect(host.querySelector('option').textContent).toBe('2 - Al & <Bo>');
        expect(host.querySelectorAll('[data-dm-t]').length).toBe(2);

        who.value = 'Cy';
        flushSync();
        expect(host.querySelector('textarea').value).toBe('Dear Cy, & 2 more');
        expect(host.querySelector('option').textContent).toBe('2 - Cy');
    });

    it('renders mixed text once without a reactive runtime, and on update', () => {
        const host = document.createElement('div');
        const controller = compile('<textarea>Dear {{who}},</textarea>', {who: 'Al'}, host);
        expect(host.querySelector('textarea').value).toBe('Dear Al,');
        controller.updateAll({who: 'Bo'});
        expect(host.querySelector('textarea').value).toBe('Dear Bo,');
    });

    it('drops the newline after <textarea>, as the parser does', () => {
        const host = document.createElement('div');
        const who = observable('Al');
        compile('<textarea>\nDear {{who.value}},\n</textarea>', {who}, host, undefined, {reactive: true});
        flushSync();
        expect(host.querySelector('textarea').value).toBe('Dear Al,\n');
    });

    it('gives mixed text in a keyed row its context names', () => {
        const host = document.createElement('div');
        const rows = observableArray([{id: 'a', n: 1}, {id: 'b', n: 2}]);
        const t = observable('T');
        compile(
            '{{#each rows.value key=id}}<textarea>{{@index}}/{{$index + 1}} {{n}} {{$parent.t.value}}</textarea>{{/each}}',
            {rows, t}, host, undefined, {reactive: true}
        );
        flushSync();
        const values = () => [...host.querySelectorAll('textarea')].map((el) => el.value);
        expect(values()).toEqual(['0/1 1 T', '1/2 2 T']);

        t.value = 'U';
        rows.reverse();
        flushSync();
        expect(values()).toEqual(['0/1 2 U', '1/2 1 U']);
    });

    it('still leaves <style> alone, with a warning', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const host = document.createElement('div');
        compile('<style>p { color: {{c}} }</style>', {c: 'red'}, host);
        expect(host.querySelector('style').textContent).toBe('p { color: red }');
        expect(warn.mock.calls.some(([m]) => String(m).includes('<style>'))).toBe(true);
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

describe('additions', () => {
    it('evaluates ?? and short-circuits it', () => {
        const data = {a: null, zero: 0, empty: '', b: 'fallback'};
        expect(evaluateExpression('a ?? b', data)).toBe('fallback');
        expect(evaluateExpression('missing ?? b', data)).toBe('fallback');
        expect(evaluateExpression('zero ?? b', data)).toBe(0);
        expect(evaluateExpression("empty ?? 'x'", data)).toBe('');
        expect(evaluateExpression('a ?? missing ?? 3', data)).toBe(3);
        expect(evaluateExpression('zero ?? nope(1)', data)).toBe(0);   // would warn if evaluated
        expect(evaluateExpression('a ?? 1 + 1', data)).toBe(2);
    });

    it('exports isReactive', () => {
        expect(isReactive(observable(1))).toBe(true);
        expect(isReactive(observableArray())).toBe(true);
        expect(isReactive(computed(() => 1))).toBe(true);
        expect(isReactive({value: 1})).toBe(false);
        expect(isReactive(null)).toBe(false);
    });

    it('reads an unquoted value to the next space, "=" and trailing "/" included', () => {
        const host = document.createElement('div');
        const a = observable(1);
        const id = observable(7);
        compile(
            '<p id=p data-if=a.value===2>shown</p><i data-bind-title=a.value===2?1:2></i>'
            + '<a id=q href=/p?a=1&amp;b={{id.value}}>q</a><a id=s href=/x/{{id.value}}/>s</a>',
            {a, id}, host, undefined, {reactive: true}
        );
        flushSync();
        expect(host.querySelector('#p')).toBe(null);
        expect(host.querySelector('i').title).toBe('2');
        expect(host.querySelector('#q').getAttribute('href')).toBe('/p?a=1&b=7');
        expect(host.querySelector('#q').hasAttribute('b')).toBe(false);
        expect(host.querySelector('#s').getAttribute('href')).toBe('/x/7/');
        expect(host.querySelector('#s').textContent).toBe('s');

        a.value = 2;
        id.value = 8;
        flushSync();
        expect(host.querySelector('#p').textContent).toBe('shown');
        expect(host.querySelector('#q').getAttribute('href')).toBe('/p?a=1&b=8');
        expect(host.querySelector('#s').getAttribute('href')).toBe('/x/8/');
    });

    it('does not let an unquoted placeholder spill into other attributes', () => {
        const host = document.createElement('div');
        compile(
            '<p id=a title={{t}} class=x>a</p><input value={{v}}><ul>{{#each xs}}<li title={{t}}>r</li>{{/each}}</ul>',
            {t: 'x onmouseover=alert(1)', v: 'V W', xs: [{t: 'y onclick=z()'}]}, host, undefined, {warnUnkeyed: false}
        );
        const p = host.querySelector('#a');
        expect(p.title).toBe('x onmouseover=alert(1)');
        expect(p.hasAttribute('onmouseover')).toBe(false);
        expect(p.className).toBe('x');
        expect(host.querySelector('input').getAttribute('value')).toBe('V W');
        expect(host.querySelector('li').title).toBe('y onclick=z()');
        expect(host.querySelector('li').hasAttribute('onclick')).toBe(false);
    });

    it('does not mistake prose for a data-each attribute', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        compile('<p title="x data-each=rows y">some text data-each=rows here</p>', {}, document.createElement('div'));
        expect(warn).not.toHaveBeenCalled();
    });

    it('reads unquoted attribute values in a compiled template', () => {
        const host = document.createElement('div');
        const on = observable(true);
        const clicked = vi.fn();
        compile(
            '<p id=a data-if=on.value title={{label}}>x</p><button data-on-click=go data-bind-disabled=!on.value>b</button>',
            {on, label: 'hi', go: clicked}, host, undefined, {reactive: true}
        );
        flushSync();
        expect(host.querySelector('#a').title).toBe('hi');
        host.querySelector('button').click();
        expect(clicked).toHaveBeenCalledTimes(1);

        on.value = false;
        flushSync();
        expect(host.querySelector('#a')).toBe(null);
        expect(host.querySelector('button').disabled).toBe(true);
    });

    describe('keyed list moves', () => {
        const setup = (ids) => {
            const host = document.createElement('div');
            const rows = observableArray(ids.map((id) => ({id})));
            compile('<ul>{{#each rows.value key=id}}<li>{{id}}</li>{{/each}}</ul>', {rows}, host, undefined, {reactive: true});
            flushSync();
            const ul = host.querySelector('ul');
            const moved = new Set();
            const insertBefore = ul.insertBefore.bind(ul);
            ul.insertBefore = (node, ref) => {
                if (node.nodeType === 1) moved.add(node.textContent);
                return insertBefore(node, ref);
            };
            const order = () => [...ul.querySelectorAll('li')].map((li) => li.textContent).join('');
            const set = (next) => {
                moved.clear();
                rows.value = [...next].map((id) => ({id}));
                flushSync();
                return [...moved].sort().join('');
            };
            return {order, set, ul};
        };

        it('moves one row when the first goes to the end', () => {
            const list = setup([...'abcde']);
            const nodes = [...list.ul.querySelectorAll('li')];
            expect(list.set('bcdea')).toBe('a');
            expect(list.order()).toBe('bcdea');
            expect([...list.ul.querySelectorAll('li')]).toEqual([nodes[1], nodes[2], nodes[3], nodes[4], nodes[0]]);
        });

        it('moves one row when the last goes to the front', () => {
            const list = setup([...'abcde']);
            expect(list.set('eabcd')).toBe('e');
            expect(list.order()).toBe('eabcd');
        });

        it('touches nothing when the order is unchanged, and only the new row on insert', () => {
            const list = setup([...'abc']);
            expect(list.set('abc')).toBe('');
            expect(list.set('abxc')).toBe('x');
            expect(list.order()).toBe('abxc');
            expect(list.set('ac')).toBe('');
            expect(list.order()).toBe('ac');
        });

        it('ends in the right order after arbitrary shuffles with adds and removes', () => {
            const list = setup([...'abcdefgh']);
            for (const next of ['hgfedcba', 'aXcYeZg', 'gZeYcXa', 'ZYXabc', 'cabQ', '', 'pq', 'qp']) {
                list.set(next);
                expect(list.order()).toBe(next);
            }
        });
    });
});

describe('follow-ups', () => {
    it('keeps class getters, and frozen items, inside a string-rendered {{#each}}', () => {
        class Person {
            #first;
            constructor(first, last) { this.#first = first; this.last = last; }
            get full() { return `${this.#first} ${this.last}`; }
        }
        const people = [new Person('Ada', 'L'), Object.freeze({full: 'Bo F', last: 'F'})];
        expect(renderTemplate('{{#each people}}{{@index}}:{{full}}/{{last}}{{#if @last}}.{{/if}} {{/each}}', {people}))
            .toBe('0:Ada L/L 1:Bo F/F. ');
        expect(renderTemplate('{{#each xs}}{{.}}|{{/each}}', {xs: [1, [2, 3], 'a']})).toBe('1|2,3|a|');
        expect(renderTemplate("{{#each people}}{{ last === 'L' ? 'yes' : 'no' }}{{/each}}", {people})).toBe('yesno');
    });

    it('accepts optional chaining as a plain member read', () => {
        const data = {user: {name: 'Ada', tags: ['x']}, none: null};
        expect(evaluateExpression('user?.name', data)).toBe('Ada');
        expect(evaluateExpression('none?.name', data)).toBe(undefined);
        expect(evaluateExpression('none?.name ?? "anon"', data)).toBe('anon');
        expect(evaluateExpression('user?.tags?.[0]', data)).toBe('x');
        expect(evaluateExpression('user?.name ? 1 : 2', data)).toBe(1);
        expect(evaluateExpression('none ? 1 : 2', data)).toBe(2);
        expect(evaluateExpression('len?.(user.tags)', data)).toBe(1);
    });

    it('renders {{else}} for an empty unkeyed {{#each}}', () => {
        const tpl = '{{#each xs}}<i>{{.}}</i>{{else}}none{{/each}}';
        expect(renderTemplate(tpl, {xs: []})).toBe('none');
        expect(renderTemplate(tpl, {})).toBe('none');
        expect(renderTemplate(tpl, {xs: [1, 2]})).toBe('<i>1</i><i>2</i>');
        expect(renderTemplate('{{#each xs}}{{#if .}}y{{else}}n{{/if}}{{/each}}', {xs: [0, 1]})).toBe('ny');
    });

    it('shows and hides the {{else}} of a keyed {{#each}} as rows come and go', () => {
        const host = document.createElement('div');
        const rows = observableArray([]);
        compile(
            '<ul>{{#each rows.value key=id}}<li>{{id}}{{#if id}}!{{else}}?{{/if}}</li>{{else}}<li class="empty">Nothing yet</li>{{/each }}</ul>',
            {rows}, host, undefined, {reactive: true}
        );
        flushSync();
        const text = () => [...host.querySelectorAll('li')].map((li) => li.textContent).join(',');
        expect(text()).toBe('Nothing yet');

        rows.push({id: 1}, {id: 0});
        flushSync();
        expect(text()).toBe('1!,0?');
        const first = host.querySelector('li');

        rows.push({id: 2});
        flushSync();
        expect(host.querySelector('li')).toBe(first);

        rows.removeAll();
        flushSync();
        expect(text()).toBe('Nothing yet');
    });

    it('compiles a component once per render function', () => {
        registerComponent('sweep-twice', {template: '<u title="{{n}}">x</u>'});
        const custom = vi.fn(renderTemplate);
        const a = document.createElement('div');
        const b = document.createElement('div');
        const markup = '<div data-component="\'sweep-twice\'" data-param-n="\'abc\'"></div>';
        const one = compile(markup, {}, a, undefined, {reactive: true});
        const two = compile(markup, {}, b, custom, {reactive: true});
        flushSync();
        expect(a.querySelector('u').title).toBe('abc');
        expect(b.querySelector('u').title).toBe('abc');
        // The second compile's component must render through ITS renderer.
        expect(custom.mock.calls.some(([tpl]) => tpl === '{{n}}')).toBe(true);
        one.destroy();
        two.destroy();
        unregisterComponent('sweep-twice');
    });

    it('re-runs a reader of the keys when one is added or deleted through a tracking proxy', () => {
        const deps = new DepMap();
        const state = trackingProxy({a: 1}, (key) => deps.for(key));
        const seen = [];
        effect(() => seen.push(Object.keys(state).join('')));

        state.b = 2;
        flushSync();
        state.b = 3;            // not a new key: the key readers stay quiet
        flushSync();
        delete state.a;
        flushSync();
        delete state.b;
        flushSync();

        expect(seen).toEqual(['a', 'ab', 'b', '']);
    });

    it('still routes writes through onSet, and reports a new key', () => {
        const deps = new DepMap();
        const target = {};
        const onSet = vi.fn((key, value) => { target[key] = value; });
        const state = trackingProxy(target, (key) => deps.for(key), {onSet});
        const seen = [];
        effect(() => seen.push(Object.keys(state).length));
        state.x = 1;
        flushSync();
        expect(onSet).toHaveBeenCalledWith('x', 1);
        expect(seen).toEqual([0, 1]);
    });
});
