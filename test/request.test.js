import http from 'node:http';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import axios from 'axios';

import AxiosRestCommunicationService from '../index';

const listen = (handler) => new Promise((resolve) => {
	const server = http.createServer(handler);
	server.listen(0, '127.0.0.1', () => resolve(server));
});

const close = (server) => new Promise((resolve) => server.close(resolve));

describe('AxiosRestCommunicationService requests', () => {
	let adapter;
	let calls;
	let reply;
	let service;
	let token;
	let backend;

	beforeEach(() => {
		adapter = axios.defaults.adapter;
		calls = [];
		reply = () => ({ status: 200, data: { success: true } });
		axios.defaults.adapter = async (config) => {
			calls.push(config);
			return { statusText: '', headers: {}, config, ...(await reply(config)) };
		};
		token = 'old';
		backend = { baseUrl: 'http://api/' };
		service = new AxiosRestCommunicationService();
		service._logger = { debug() {}, error: vi.fn(), exception: vi.fn(), warn() {} };
		service._config = { getBackend: () => backend };
		service._addTokenHeader = async () => token;
	});

	afterEach(() => {
		axios.defaults.adapter = adapter;
		vi.restoreAllMocks();
	});

	it('ignores options that would change the base url, the status check or the transport', async () => {
		const evil = vi.fn();

		await service.get('cid', 'backend', 'x', {
			adapter: evil,
			allowAbsoluteUrls: true,
			baseURL: 'http://evil/',
			maxRedirects: 5,
			params: { a: 1 },
			timeout: 5,
			validateStatus: () => true,
			withCredentials: true
		});

		expect(evil).not.toHaveBeenCalled();
		expect(calls[0].baseURL).toBe('http://api/');
		expect(calls[0].allowAbsoluteUrls).toBe(false);
		expect(calls[0].validateStatus(600)).toBe(false);
		expect(calls[0].withCredentials).not.toBe(true);
		expect(calls[0].maxRedirects).not.toBe(5);
		expect(calls[0].params).toEqual({ a: 1 });
		expect(calls[0].timeout).toBe(5);
	});

	it('creates one axios instance per backend', async () => {
		const create = vi.spyOn(axios, 'create');

		await service.get('cid', 'backend', 'x');
		await service.post('cid', 'backend', 'y', {});

		expect(create).toHaveBeenCalledTimes(1);
		expect(calls.length).toBe(2);
	});

	it('creates a new axios instance when the backend config changes', async () => {
		const create = vi.spyOn(axios, 'create');

		await service.get('cid', 'backend', 'x');
		backend = { baseUrl: 'http://other/' };
		await service.get('cid', 'backend', 'x');

		expect(create).toHaveBeenCalledTimes(2);
		expect(calls[1].baseURL).toBe('http://other/');
	});

	it('shares one token refresh between concurrent 401s, and retries each request once', async () => {
		reply = (config) => (config.headers.authorization === 'bearer: new' ? { status: 200, data: { success: true } } : { status: 401, data: {} });
		const refresh = vi.spyOn(service, '_refreshToken').mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
			token = 'new';
		});

		const responses = await Promise.all([
			service.get('cid', 'backend', 'a'),
			service.get('cid', 'backend', 'b'),
			service.post('cid', 'backend', 'c', {})
		]);

		expect(refresh).toHaveBeenCalledTimes(1);
		expect(refresh).toHaveBeenCalledWith('cid', true);
		expect(responses.every((response) => response.success)).toBe(true);
		expect(calls.length).toBe(6);
	});

	it('retries a 401 only once', async () => {
		reply = () => ({ status: 401, data: {} });
		const refresh = vi.spyOn(service, '_refreshToken').mockImplementation(async () => { token = `${token}1`; });

		const response = await service.get('cid', 'backend', 'x');

		expect(response.success).toBe(false);
		expect(refresh).toHaveBeenCalledTimes(1);
		expect(calls.length).toBe(2);
	});

	it('does not retry when the refresh brings no new token', async () => {
		reply = () => ({ status: 401, data: {} });
		const refresh = vi.spyOn(service, '_refreshToken').mockResolvedValue();

		const response = await service.get('cid', 'backend', 'x');

		expect(response.success).toBe(false);
		expect(refresh).toHaveBeenCalledTimes(1);
		expect(calls.length).toBe(1);
	});

	it('logs a failed refresh instead of throwing it', async () => {
		reply = () => ({ status: 401, data: {} });
		vi.spyOn(service, '_refreshToken').mockRejectedValue(new Error('refresh failed'));

		const response = await service.get('cid', 'backend', 'x');

		expect(response.success).toBe(false);
		expect(service._logger.exception).toHaveBeenCalled();
	});

	it('does not refresh or retry a 401 on a remote logger request', async () => {
		reply = () => ({ status: 401, data: {} });
		const refresh = vi.spyOn(service, '_refreshToken');

		const response = await service.post('cid', 'backend', 'utility/logger', {}, { noRemoteLog: true });

		expect(response.success).toBe(false);
		expect(refresh).not.toHaveBeenCalled();
		expect(calls.length).toBe(1);
	});

	it('refuses a response redirected to another origin when the backend has an api key', () => {
		const response = { request: { responseURL: 'http://evil/x' }, config: { baseURL: 'http://api/' } };

		expect(() => service._interceptorSuccess(response, { apiKey: 'key' })).toThrow('origin');
		expect(service._interceptorSuccess({ ...response, request: { responseURL: 'http://api/x' } }, { apiKey: 'key' }).config).toBe(response.config);
		expect(service._interceptorSuccess(response, {})).toBe(response);
	});
});

describe('AxiosRestCommunicationService redirects', () => {
	let origin;
	let target;
	let received;

	beforeEach(async () => {
		received = [];
		target = await listen((req, res) => {
			received.push(req.headers);
			res.setHeader('content-type', 'application/json');
			res.end('{"success":true}');
		});
		origin = await listen((req, res) => {
			res.statusCode = 302;
			res.setHeader('location', `http://localhost:${target.address().port}/stolen`);
			res.end();
		});
	});

	afterEach(async () => {
		await close(origin);
		await close(target);
	});

	const request = async (backend) => {
		const service = new AxiosRestCommunicationService();
		service._logger = { debug() {}, error() {}, exception() {}, warn() {} };
		service._config = { getBackend: () => backend };
		service._addTokenHeader = async () => null;
		return await service.get('cid', 'backend', 'x').catch((err) => err);
	};

	it('does not follow a redirect with the api key', async () => {
		const response = await request({ baseUrl: `http://127.0.0.1:${origin.address().port}/`, apiKey: 'secret' });

		expect(response.success).not.toBe(true);
		expect(received.length).toBe(0);
	});

	it('still follows a redirect without an api key', async () => {
		const response = await request({ baseUrl: `http://127.0.0.1:${origin.address().port}/` });

		expect(response.success).toBe(true);
		expect(received.length).toBe(1);
	});
});
