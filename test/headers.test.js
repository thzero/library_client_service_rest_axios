import { afterEach, describe, expect, it, vi } from 'vitest';

import axios from 'axios';

import AxiosRestCommunicationService from '../index';

const service = (backend = { baseUrl: 'http://api/' }) => {
	const result = new AxiosRestCommunicationService();
	result._logger = { debug() {}, error() {}, exception() {} };
	result._config = { getBackend: () => backend };
	result._addTokenHeader = async () => 'token';
	return result;
};

const capture = async (executor) => {
	let captured = null;
	executor.instance.defaults.adapter = async (config) => {
		captured = config;
		return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
	};
	await executor.get('x');
	return captured;
};

const create = async (opts, backend) => capture(await service(backend)._create('cid', 'backend', opts));

describe('AxiosRestCommunicationService headers', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('sends a caller\'s headers with the defaults', async () => {
		const options = await create({ headers: { 'x-extra': 'yes' } });

		// merged into opts and never sent; and spreading opts would have replaced the
		// token and correlation id with the caller's map alone
		expect(options.headers['x-extra']).toBe('yes');
		expect(options.headers['correlation-id']).toBe('cid');
		expect(options.headers.authorization).toContain('token');
	});

	it('keeps the other options it is given', async () => {
		const options = await create({ timeout: 5 });

		expect(options.timeout).toBe(5);
		expect(options.headers['correlation-id']).toBe('cid');
	});

	it('defaults the timeout to 30 seconds', async () => {
		const options = await create();

		expect(options.timeout).toBe(30000);
	});

	it('redacts the auth headers and refuses absolute urls, whatever the caller passes', async () => {
		const options = await create({ allowAbsoluteUrls: true, redact: [ 'x-other' ] });

		expect(options.allowAbsoluteUrls).toBe(false);
		expect(options.redact).toEqual(expect.arrayContaining([ 'authorization', 'x-api-key', 'x-other' ]));
	});

	it('does not send the token to an absolute url', async () => {
		const executor = await service()._create('cid', 'backend');
		let url = null;
		executor.instance.defaults.adapter = async (config) => {
			url = axios.getUri(config);
			return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
		};

		await executor.get('http://evil/steal');

		expect(url.startsWith('http://api/')).toBe(true);
	});

	it('encodes replacements', async () => {
		const options = await create({ replacements: { tenant: 'a/b@c?d#e' } }, { baseUrl: 'http://api/{tenant}/' });

		expect(options.baseURL).toBe('http://api/a%2Fb%40c%3Fd%23e/');
	});

	it('throws on a missing replacement', async () => {
		await expect(service({ baseUrl: 'http://api/{tenant}/' })._create('cid', 'backend', { replacements: {} })).rejects.toThrow('tenant');
	});
});
