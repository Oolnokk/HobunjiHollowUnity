// Storage isolation primitives (window.HobunjiStorageIsolation).
//
// A page that must not touch the player's real saves swaps window.localStorage /
// window.indexedDB for these stand-ins BEFORE any game script runs. Two callers:
//   js/precreator-arena.js     empty, throwaway storage for the preview farmer
//   js/coop-guest-sandbox.js   a private copy of the real storage for a joined co-op tab
// Inert by itself: loading this file changes nothing.
(() => {
  'use strict';
  if (window.HobunjiStorageIsolation) return;

  // A Storage look-alike over a Map, including bracket notation, key() and length.
  function makeStorage(map) {
    const api = {
      getItem: key => map.get(String(key)) ?? null,
      setItem: (key, value) => { map.set(String(key), String(value)); },
      removeItem: key => { map.delete(String(key)); },
      clear: () => map.clear(),
      key: i => [...map.keys()][Number(i)] ?? null,
    };
    return new Proxy(api, {
      get(target, prop) {
        if (prop === 'length') return map.size;
        return Object.prototype.hasOwnProperty.call(target, prop) ? target[prop] : map.get(String(prop));
      },
      set(_target, prop, value) { if (typeof prop === 'string') map.set(prop, String(value)); return true; },
      deleteProperty(_target, prop) { if (typeof prop === 'string') map.delete(prop); return true; },
      has(target, prop) { return Object.prototype.hasOwnProperty.call(target, prop) || map.has(String(prop)); },
      ownKeys: target => [...Reflect.ownKeys(target), ...map.keys()],
      getOwnPropertyDescriptor(target, prop) {
        const own = Reflect.getOwnPropertyDescriptor(target, prop);
        return own || (map.has(prop) ? { enumerable: true, configurable: true, writable: true, value: map.get(prop) } : undefined);
      },
    });
  }

  // An indexedDB look-alike whose every database name carries `prefix`. `names` collects the
  // prefixed names that were opened, so the caller can delete them.
  function makeIndexedDb(factory, prefix, names = new Set()) {
    return {
      open(name, version) {
        const isolated = prefix + String(name);
        names.add(isolated);
        return version === undefined ? factory.open(isolated) : factory.open(isolated, version);
      },
      deleteDatabase(name) {
        const isolated = prefix + String(name);
        names.delete(isolated);
        return factory.deleteDatabase(isolated);
      },
      cmp: (...args) => factory.cmp(...args),
      databases: async () => typeof factory.databases === 'function'
        ? (await factory.databases()).filter(db => names.has(db.name)).map(db => ({ ...db, name: db.name.slice(prefix.length) })) : [],
    };
  }

  // Throws if any of `props` cannot be redirected on window; call before replacing the first one.
  function assertRedirectable(props) {
    for (const prop of props) {
      const desc = Object.getOwnPropertyDescriptor(window, prop);
      if (desc && !desc.configurable) throw new Error('Browser disallows protected ' + prop + ' storage.');
    }
  }
  function redirect(prop, value) { Object.defineProperty(window, prop, { configurable: true, get: () => value }); }

  // A page that could not be isolated must not run on: cover it with a message and a way out.
  function showBlocked(message, linkText) {
    document.addEventListener('DOMContentLoaded', () => {
      const wrapper = document.createElement('div');
      wrapper.style.cssText = 'position:fixed;inset:0;z-index:2147483600;background:#1d3027;color:#fff;padding:22px;font:16px system-ui';
      wrapper.textContent = message;
      const link = document.createElement('a'); link.href = 'index.html';
      link.textContent = linkText; link.style.cssText = 'display:block;color:#f8d890;margin-top:20px';
      wrapper.append(link); document.body.append(wrapper);
    });
  }

  window.HobunjiStorageIsolation = { makeStorage, makeIndexedDb, assertRedirectable, redirect, showBlocked };
})();
