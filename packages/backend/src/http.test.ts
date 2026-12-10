import { describe, expect, it } from 'vitest';
import { bearer, fromLambdaEvent, invalid, toLambdaResult } from './http.js';

describe('API Gateway events', () => {
  it('reads method, path, query, headers and body of a payload 2.0 event', () => {
    const request = fromLambdaEvent({
      rawPath: '/app/groups/whatsapp/1%40g.us',
      rawQueryString: 'list=passed&limit=10&cursor=a%2Bb',
      headers: { Authorization: 'Bearer abc', 'content-type': 'application/json' },
      body: '{"allowed":true}',
      requestContext: { http: { method: 'put' } },
    });
    expect(request).toEqual({
      method: 'PUT',
      path: '/app/groups/whatsapp/1%40g.us',
      query: { list: 'passed', limit: '10', cursor: 'a+b' },
      headers: { authorization: 'Bearer abc', 'content-type': 'application/json' },
      body: '{"allowed":true}',
    });
    expect(bearer(request)).toBe('abc');
  });

  it('decodes a base64 body and copes with an empty event', () => {
    const body = Buffer.from('{"ü":1}', 'utf8').toString('base64');
    expect(fromLambdaEvent({ body, isBase64Encoded: true }).body).toBe('{"ü":1}');
    expect(fromLambdaEvent({})).toEqual({
      method: 'GET',
      path: '/',
      query: {},
      headers: {},
      body: undefined,
    });
  });

  it('reads a bearer value only from a Bearer header', () => {
    const request = (authorization: string) => fromLambdaEvent({ headers: { authorization } });
    expect(bearer(request('bearer  tok-en_1 '))).toBe('tok-en_1');
    expect(bearer(request('Basic abc'))).toBeUndefined();
    expect(bearer(request('Bearer'))).toBeUndefined();
    expect(bearer(fromLambdaEvent({}))).toBeUndefined();
  });

  it('answers JSON that no cache may keep, and no body for 204', () => {
    expect(toLambdaResult({ status: 200, body: { now: 1 } })).toEqual({
      statusCode: 200,
      headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' },
      body: '{"now":1}',
    });
    expect(toLambdaResult({ status: 204 })).toEqual({
      statusCode: 204,
      headers: { 'cache-control': 'no-store' },
    });
    expect(toLambdaResult(invalid('x must be y').toResponse())).toMatchObject({
      statusCode: 400,
      body: expect.stringContaining('"problems":["x must be y"]') as string,
    });
  });
});
