import { expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createClassifier } = require('../src/handlers');
const { inspectSelector } = require('../src/selectors');

it('recognizes fluent handlers and task subscriptions with alias and namespace imports', () => {
  const source = `
    import { state as defineState, tasks as defineTasks } from '@evst/ngrx-store';
    import * as sugar from '@evst/ngrx-store';
    const base = defineState('books', { loading: false });
    const books = base.on(Events.entered, s => ({...s, loading: true}))
      .on(Events.loaded, Events.failed, s => ({...s, loading: false}));
    const more = sugar.state('more', {}).on(Events.entered, s => s);
    const jobs = defineTasks((when) => ({
      load: when(Events.entered, Events.retry, pipe => pipe()),
      log: when(Events.loaded, pipe => pipe(), { dispatch: false }),
    }));
    const noise = other.on(Events.entered, s => s);
    function shadow(defineState) { defineState('fake', {}).on(Events.entered, s => s); }
    const fake = otherTasks(on => ({ load: on(Events.entered, pipe => pipe()) }));
  `;

  const registrations = createClassifier('/state.ts', source).registrations;

  expect(registrations.map((x) => [x.kind, x.name, source.slice(x.start, x.end)])).toEqual([
    ['Reducer', 'books', 'loaded'],
    ['Reducer', 'books', 'failed'],
    ['Reducer', 'books', 'entered'],
    ['Reducer', 'more', 'entered'],
    ['Effect', 'load', 'entered'],
    ['Effect', 'load', 'retry'],
    ['Effect', 'log', 'loaded'],
  ]);
  expect(
    new Set(registrations.filter((x) => x.name === 'books').map((x) => x.registrationStart)).size,
  ).toBe(2);
});

it.each(['subscribe', 'handle'])('ignores retired EVST %s collections', (method) => {
  const source = `
    import { state, task } from '@evst/ngrx-store';
    const books = state('books', { loading: false }).${method}(on => ({
      beginLoading: on(Events.entered, state => ({ ...state, loading: true })),
      finishLoading: on(Events.loaded, Events.failed, state => ({ ...state, loading: false })),
    }));
    const jobs = task.${method}(on => ({
      load: on(Events.entered, pipe => pipe()),
    }));
  `;

  const registrations = createClassifier('/state.ts', source).registrations;

  expect(registrations).toEqual([]);
});

it('ignores unrelated subscriptions and shadowed EVST factories', () => {
  const source = `
    import { state, task } from '@evst/ngrx-store';
    const unrelated = source$.subscribe(on => ({ ignored: on(Events.entered, s => s) }));
    const other = otherTask.subscribe(on => ({ ignored: on(Events.entered, pipe => pipe()) }));
    function shadow(state, task) {
      state('fake', {}).state(on => ({ ignored: on(Events.entered, s => s) }));
      task(on => ({ ignored: on(Events.entered, pipe => pipe()) }));
    }
  `;

  expect(createClassifier('/state.ts', source).registrations).toEqual([]);
});

it('follows aliased and block-bodied EVST handler builders', () => {
  const source = `
    import { state, task } from '@evst/ngrx-store';
    const buildStateHandlers = on => {
      const handlers = { begin: on(Events.entered, state => state) };
      return { ...handlers, finish: on(Events.loaded, state => state) };
    };
    const books = state('books', {}).state(buildStateHandlers);
    const buildTasks = on => ({ load: on(Events.entered, pipe => pipe()) });
    const jobs = task(buildTasks);
  `;

  const registrations = createClassifier('/state.ts', source).registrations;

  expect(registrations.map((x) => [x.kind, x.name, source.slice(x.start, x.end)])).toEqual([
    ['Reducer', 'begin', 'entered'],
    ['Reducer', 'finish', 'loaded'],
    ['Effect', 'load', 'entered'],
  ]);
});

it('follows task outputs, sources, renamed pipes, and dispatch:false without counting discarded values', () => {
  const source = `
    import { tasks } from '@evst/ngrx-store';
    import { map, tap, switchMap, catchError, of } from 'rxjs';
    const jobs = tasks((when) => ({
      load: when(Events.entered, (flow) => flow(
        switchMap(() => api.load().pipe(
          tap(() => Events.discarded()),
          map(data => Events.loaded({data})),
          catchError(() => of(Events.failed()))
        ))
      )),
      source: when(() => of(Events.started())),
      silent: when(Events.loaded, pipe => pipe(map(() => Events.silent())), { dispatch: false }),
      replaced: when(Events.loaded, pipe => pipe(map(() => Events.replaced()), map(() => 0))),
      custom: when(Events.loaded, pipe => pipe(map(() => Events.unknown()), customOperator())),
    }));
    Events.entered.publish();
    Events.loaded({data: []});
  `;

  const publishers = createClassifier('/tasks.ts', source, 'publishers').registrations;

  expect(publishers.map((x) => [x.kind, x.eventName])).toEqual([
    ['Effect', 'Events.loaded'],
    ['Effect', 'Events.failed'],
    ['Effect', 'Events.started'],
    ['Dispatch', 'Events.entered'],
  ]);
  const subscriber = createClassifier('/tasks.ts', source).registrations.find(
    (x) => x.name === 'load',
  );

  expect(
    publishers
      .filter((x) => x.name === 'load')
      .every((x) => x.effectStart === subscriber.effectStart),
  ).toBe(true);
  expect(publishers.at(-1).sugarPublish).toBe(true);
});

const state = `
  import { state as defineState, view as derive } from '@evst/ngrx-store';
  const initial = { ids: [], selectedId: null, loading: false, nested: { title: '' } };
  export const books = defineState('books', initial)
    .on(Events.entered, s => ({ ...s, loading: true }))
    .on(Events.loaded, (s, { ids }) => ({ ...s, ids, loading: false }))
    .on(Events.selected, (s, { id }) => ({ ...s, selectedId: id }))
    .on(Events.title, (s, { title }) => ({ ...s, nested: { ...s.nested, title } }))
    .view(({ ids: allIds, selectedId, nested }) => ({
      selected: derive(allIds, selectedId, (ids, id) => ids.includes(id)),
      title: derive(nested, n => n.title),
    }))
    .view(v => ({ upper: derive(v.title, t => t.toUpperCase()) }));
  export const booksViews = books.views;
`;

function inspectUsage(usage, name) {
  const files = new Map([
    ['/state.ts', state],
    ['/use.ts', `import { books, booksViews as views } from './state'; ${usage}`],
  ]);

  const source = files.get('/use.ts');

  return inspectSelector(files, '/use.ts', source.lastIndexOf(name));
}

it.each([
  ['books.views.ids.signal()', 'ids', ['books.ids'], ['on(Events.loaded)']],
  [
    'views.selected.observable()',
    'selected',
    ['books.ids', 'books.selectedId'],
    ['on(Events.loaded)', 'on(Events.selected)'],
  ],
  ['views.upper.signal()', 'upper', ['books.nested.title'], ['on(Events.title)']],
  [
    'views.root.signal()',
    'root',
    ['books'],
    ['on(Events.entered)', 'on(Events.loaded)', 'on(Events.selected)', 'on(Events.title)'],
  ],
  [
    'const { title: caption } = views; caption.signal()',
    'caption',
    ['books.nested.title'],
    ['on(Events.title)'],
  ],
])('traces %s to state and only relevant fluent reducer blocks', (usage, name, paths, handlers) => {
  const result = inspectUsage(usage, name);

  expect(result.groups[1].children.map((x) => x.label)).toEqual(paths);
  const blocks = result.groups[2].children.flatMap((x) => x.children);

  expect(blocks.map((x) => x.label)).toEqual(handlers);

  for (const block of blocks) {
    expect(state.slice(block.start, block.end)).toMatch(/^on\(/);
    expect(state.slice(block.start, block.end)).not.toContain('.view');
  }

  expect(result.groups[3].children.filter((x) => x.fileName === '/use.ts')).toHaveLength(
    name === 'caption' ? 2 : 1,
  );
});

it('traces EVST views as selectors', () => {
  const source = `
    import { state, view } from '@evst/ngrx-store';
    const books = state('books', { ids: [] })
      .on(Events.loaded, (current, { ids }) => ({ ...current, ids }))
      .view(({ ids }) => ({ collection: view(ids, value => value) }));
    books.views.collection.signal();
  `;

  const result = inspectSelector(
    new Map([['/evst.ts', source]]),
    '/evst.ts',
    source.lastIndexOf('collection.signal') + 1,
  );

  expect(result.groups[1].children).toEqual([{ label: 'books.ids' }]);
  expect(
    result.groups[2].children.flatMap((group) => group.children).map((item) => item.label),
  ).toEqual(['on(Events.loaded)']);
});

it('traces derived EVST views and named state handlers', () => {
  const source = `
    import { state, view } from '@evst/ngrx-store';
    const books = state('books', { ids: [] })
      .view(({ ids }) => ({ collection: view(ids, value => value) }))
      .state(on => ({ storeBooks: on(Events.loaded, (current, { ids }) => ({ ...current, ids })) }));
    books.views.collection.signal();
  `;

  const result = inspectSelector(
    new Map([['/evst.ts', source]]),
    '/evst.ts',
    source.lastIndexOf('collection.signal') + 1,
  );

  expect(result.groups[1].children).toEqual([{ label: 'books.ids' }]);
  expect(
    result.groups[2].children.flatMap((group) => group.children).map((item) => item.label),
  ).toEqual(['on(Events.loaded)']);
});

it('traces block-bodied and spread named state handlers', () => {
  const source = `
    import { state, view } from '@evst/ngrx-store';
    const buildHandlers = on => {
      const handlers = { storeBooks: on(Events.loaded, (current, { ids }) => ({ ...current, ids })) };
      return { ...handlers };
    };
    const books = state('books', { ids: [] })
      .view(({ ids }) => ({ collection: view(ids, value => value) }))
      .state(buildHandlers);
    books.views.collection.signal();
  `;

  const result = inspectSelector(
    new Map([['/evst.ts', source]]),
    '/evst.ts',
    source.lastIndexOf('collection.signal') + 1,
  );

  expect(
    result.groups[2].children.flatMap((group) => group.children).map((item) => item.label),
  ).toEqual(['on(Events.loaded)']);
});

it('recognizes EVST event publishers, state handlers, and tasks', () => {
  const source = `
    import { map } from 'rxjs';
    import { state, tasks } from '@evst/ngrx-store';
    const books = state('books', { loaded: false })
      .on(Events.loaded, current => ({ ...current, loaded: true }));
    const jobs = tasks(on => ({
      load: on(Events.entered, pipe => pipe(map(() => Events.loaded()))),
    }));
    Events.entered.publish();
  `;

  const subscribers = createClassifier('/evst.ts', source).registrations;
  const publishers = createClassifier('/evst.ts', source, 'publishers').registrations;

  expect(subscribers.map((entry) => [entry.kind, source.slice(entry.start, entry.end)])).toEqual([
    ['Reducer', 'loaded'],
    ['Effect', 'entered'],
  ]);
  expect(publishers.map((entry) => [entry.kind, entry.eventName])).toEqual([
    ['Effect', 'Events.loaded'],
    ['Dispatch', 'Events.entered'],
  ]);
});

it('composes standalone views with ordinary NgRx selectors and views from other features', () => {
  const source = `
    import * as sugar from '@evst/ngrx-store';
    import { booksViews } from './state';
    const auth = sugar.state('auth', { user: null });
    const standard = createFeatureSelector('settings');
    const combined = sugar.view(booksViews.selected, auth.views.user, standard, (a, b, c) => [a,b,c]);
    combined;
  `;

  const result = inspectSelector(
    new Map([
      ['/state.ts', state],
      ['/use.ts', source],
    ]),
    '/use.ts',
    source.lastIndexOf('combined'),
  );

  expect(result.groups[1].children.map((x) => x.label)).toEqual([
    'books.ids',
    'books.selectedId',
    'auth.user',
    'settings',
  ]);
});

it('keeps generated view identities separate for two features sharing initial state', () => {
  const source = `import { state } from '@evst/ngrx-store'; const initial = { count: 0 };
    const a = state('a', initial); const b = state('b', initial); a.views.count; b.views.count;`;

  const files = new Map([['/state.ts', source]]);
  const a = inspectSelector(files, '/state.ts', source.indexOf('a.views.count') + 8);
  const b = inspectSelector(files, '/state.ts', source.indexOf('b.views.count') + 8);

  expect(a.id).not.toBe(b.id);
  expect(a.groups[1].children).toEqual([{ label: 'a.count' }]);
  expect(b.groups[1].children).toEqual([{ label: 'b.count' }]);
});

it('does not interpret unrelated state and view APIs as Sugar', () => {
  const source = `import { state, view } from 'other-library';
    const feature = state('fake', {count: 0});
    const derived = view(feature.views.count, x => x); feature.views.count; derived;`;

  const files = new Map([['/state.ts', source]]);

  expect(inspectSelector(files, '/state.ts', source.lastIndexOf('derived'))).toBeUndefined();
  expect(inspectSelector(files, '/state.ts', source.lastIndexOf('count'))).toBeUndefined();
});

it.each(['@evst/ngrx', '@ngrx-sugar/store', '@ngrx-eventify/store'])(
  'does not recognize the retired package %s',
  (packageName) => {
    const source = `import { state } from '${packageName}';
      const books = state('books', { count: 0 }); books.views.count;`;

    const files = new Map([['/state.ts', source]]);

    expect(inspectSelector(files, '/state.ts', source.lastIndexOf('count'))).toBeUndefined();
  },
);

it.each([
  ["import { evst as feature, task as jobs, view } from '@evst/ngrx-store';", 'feature', 'jobs'],
  [
    "import * as store from '@evst/ngrx-store'; import { view } from '@evst/ngrx-store';",
    'store.evst',
    'store.task',
  ],
])('recognizes current EVST counter handlers and task outputs (%s)', (imports, feature, jobs) => {
  const source = `
    ${imports}
    import { map, of, tap } from 'rxjs';
    const initial = { count: 0 };
    const counter = ${feature}('counter', initial)
      .state(on => ({
        resetToInitial: on(counterActions.resetToInitial, () => initial),
        restoreSuccess: on(counterActions.restoreSuccess, (state, { count }) => ({ ...state, count })),
      }))
      .view(({ count }) => ({ doubled: view(count, value => value * 2) }));
    const tasks = ${jobs}(on => ({
      resetCounterPristine: on(counterActions.resetToPristine, pipe => pipe(map(() => {
        try {
          const stored = localStorage.getItem('count');
          if (stored !== null) return counterActions.restoreSuccess({ count: Number(stored) });
        } catch {}
        return counterActions.resetToInitial();
      }))),
      restoreOnInit: on(() => of(counterActions.restoreSuccess({ count: 1 }))),
      silent: on(counterActions.save, pipe => pipe(map(() => counterActions.ignored())), { dispatch: false }),
      discarded: on(counterActions.save, pipe => pipe(tap(() => counterActions.discarded()))),
    }));
    counter.views.doubled.signal();
  `;

  const subscribers = createClassifier('/counter.ts', source).registrations;
  const publishers = createClassifier('/counter.ts', source, 'publishers').registrations;

  expect(
    subscribers.map((entry) => [entry.kind, entry.name, source.slice(entry.start, entry.end)]),
  ).toEqual([
    ['Reducer', 'resetToInitial', 'resetToInitial'],
    ['Reducer', 'restoreSuccess', 'restoreSuccess'],
    ['Effect', 'resetCounterPristine', 'resetToPristine'],
    ['Effect', 'silent', 'save'],
    ['Effect', 'discarded', 'save'],
  ]);
  expect(publishers.map((entry) => [entry.name, entry.eventName])).toEqual([
    ['resetCounterPristine', 'counterActions.restoreSuccess'],
    ['resetCounterPristine', 'counterActions.resetToInitial'],
    ['restoreOnInit', 'counterActions.restoreSuccess'],
  ]);
  const result = inspectSelector(
    new Map([['/counter.ts', source]]),
    '/counter.ts',
    source.lastIndexOf('doubled.signal'),
  );

  expect(result.groups[1].children).toEqual([{ label: 'counter.count' }]);
  expect(
    result.groups[2].children.flatMap((group) => group.children).map((item) => item.label),
  ).toEqual(['on(counterActions.resetToInitial)', 'on(counterActions.restoreSuccess)']);
});

it('finds promo validation publishers and subscribers in fluent EVST tasks', () => {
  const source = `
    import { evst } from '@evst/ngrx-store';
    import { of } from 'rxjs';
    import { switchMap } from 'rxjs/operators';
    const cart = evst('cart', {})
      .view(views => ({}))
      .task(on => ({ init: on(() => of(Events.started())) }))
      .state(on => ({ applyPromo: on(Events.promoApplied, state => state) }))
      .task((on, views) => ({
        validatePromo: on(Events.promoCodeSubmitted, pipe => pipe(switchMap(({ promo }) => {
          if (!promo) return of(Events.promoRejected());
          return of(Events.promoApplied({ promo }));
        }))),
        silent: on(() => of(Events.ignored()), { dispatch: false }),
      }));
    other.task(on => ({ unrelated: on(() => of(Events.unrelated())) }));
  `;

  const publishers = createClassifier('/cart.ts', source, 'publishers').registrations;
  const subscribers = createClassifier('/cart.ts', source).registrations;

  expect(publishers.map(({ name, eventName }) => [name, eventName])).toEqual([
    ['init', 'Events.started'],
    ['validatePromo', 'Events.promoRejected'],
    ['validatePromo', 'Events.promoApplied'],
  ]);
  expect(subscribers.map(({ kind, name }) => [kind, name])).toEqual([
    ['Reducer', 'applyPromo'],
    ['Effect', 'validatePromo'],
  ]);
});

it('ignores unrelated and shadowed current EVST factories', () => {
  const source = `
    import { evst, task } from '@evst/ngrx-store';
    import { evst as otherFeature, task as otherTask } from 'other-library';
    import { map } from 'rxjs';
    otherFeature('fake', {}).state(on => ({ ignored: on(Events.entered, s => s) }));
    otherTask(on => ({ ignored: on(Events.entered, pipe => pipe(map(() => Events.loaded()))) }));
    function shadow(evst, task) {
      evst('fake', {}).state(on => ({ ignored: on(Events.entered, s => s) }));
      task(on => ({ ignored: on(Events.entered, pipe => pipe(map(() => Events.loaded()))) }));
    }
  `;

  expect(createClassifier('/noise.ts', source).registrations).toEqual([]);
  expect(createClassifier('/noise.ts', source, 'publishers').registrations).toEqual([]);
});
