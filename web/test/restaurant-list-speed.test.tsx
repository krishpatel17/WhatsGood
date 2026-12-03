// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import Home from '../app/page';
import { api, profileStore } from '../lib/api';
afterEach(() => {cleanup();vi.restoreAllMocks();localStorage.clear();});

it('[ai] LIST-01 the restaurant list is one plain GET: no key or JSON header, so no CORS preflight', async () => {
  profileStore.set('p1','p1.sig');
  const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({results:[{id:'r1',name:'Cafe',address:'1 Main',has_menu:true,has_reviews:false}],total:1,nextOffset:null}));
  const r=await api.search('');
  expect(r.results.map(x=>x.name)).toEqual(['Cafe']);
  expect(fetch).toHaveBeenCalledOnce();
  expect(String(fetch.mock.calls[0][0])).toMatch(/\/restaurants\?q=&limit=500$/);
  expect(fetch.mock.calls[0][1]?.headers).toBeUndefined();
});

it('[ai] LIST-02 a saved list shows at once while the fresh one loads, and the fresh one replaces it', async () => {
  localStorage.setItem('wg.restaurantList',JSON.stringify({results:[{id:'old',name:'Saved Bistro',address:'2 Main',has_menu:true,has_reviews:true}],savedAt:1}));
  let resolve!:(v:Awaited<ReturnType<typeof api.search>>)=>void;
  vi.spyOn(api,'search').mockReturnValue(new Promise(r=>{resolve=r;}));
  render(<Home />);
  expect(await screen.findByText('Saved Bistro')).toBeTruthy();
  resolve({results:[{id:'new',name:'Fresh Diner',address:'3 Main',has_menu:true,has_reviews:true}],suggest:undefined});
  expect(await screen.findByText('Fresh Diner')).toBeTruthy();
  expect(screen.queryByText('Saved Bistro')).toBeNull();
  expect(JSON.parse(localStorage.getItem('wg.restaurantList')!).results[0].name).toBe('Fresh Diner');
});

it('[ai] LIST-03 a failed refresh keeps the saved list on screen instead of an error', async () => {
  localStorage.setItem('wg.restaurantList',JSON.stringify({results:[{id:'old',name:'Saved Bistro',address:'2 Main',has_menu:true,has_reviews:true}],savedAt:1}));
  vi.spyOn(api,'search').mockRejectedValue(new Error('offline'));
  render(<Home />);
  expect(await screen.findByText('Saved Bistro')).toBeTruthy();
  await new Promise(r=>setTimeout(r,20));
  expect(screen.getByText('Saved Bistro')).toBeTruthy();
});
