import { ROUTES, type RouteName } from '@socialtrap/core';
import { describe, expect, it } from 'vitest';
import { matchRoute } from './router.js';

describe('matching a request to a route of the contract', () => {
  it('finds every route by its own method and path', () => {
    for (const [name, route] of Object.entries(ROUTES) as [RouteName, string][]) {
      const [method = '', path = ''] = route.split(' ');
      expect(matchRoute(method, path.replace(/:\w+/g, 'x'))?.name, route).toBe(name);
    }
  });

  it('prefers fixed text over a parameter', () => {
    expect(matchRoute('PUT', '/app/rules/order')).toEqual({ name: 'reorderRules', params: {} });
    expect(matchRoute('PUT', '/app/rules/r-1')).toEqual({
      name: 'updateRule',
      params: { id: 'r-1' },
    });
    expect(matchRoute('POST', '/app/messages/seen')?.name).toBe('markSeen');
    expect(matchRoute('GET', '/app/messages/seen')).toEqual({
      name: 'getMessage',
      params: { key: 'seen' },
    });
  });

  it('reads path parameters whether or not the gateway decoded them already', () => {
    const expected = { name: 'updateGroup', params: { platform: 'whatsapp', id: '120363@g.us' } };
    expect(matchRoute('PUT', '/app/groups/whatsapp/120363%40g.us')).toEqual(expected);
    expect(matchRoute('PUT', '/app/groups/whatsapp/120363@g.us')).toEqual(expected);
    // A stray percent sign is taken as it is, not refused.
    expect(matchRoute('GET', '/app/commands/100%')?.params).toEqual({ id: '100%' });
  });

  it('matches nothing else', () => {
    expect(matchRoute('GET', '/')).toBeUndefined();
    expect(matchRoute('DELETE', '/app/status')).toBeUndefined();
    expect(matchRoute('GET', '/app/status/extra')).toBeUndefined();
    expect(matchRoute('GET', '/app')).toBeUndefined();
  });
});
