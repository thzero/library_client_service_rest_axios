import axios from 'axios';

// import crc32 from 'crc/crc32'

import LibraryClientConstants from '@thzero/library_client/constants';

import LibraryCommonUtility from '@thzero/library_common/utility';
import Response from '@thzero/library_common/response';

import RestCommunicationService from '@thzero/library_client/service/restCommunication';

const separator = ': ';
const acceptType = 'accept';
const contentType = 'Content-Type';
const contentTypeJson = 'application/json';
const defaultTimeout = 30000;
const allowedOptions = [ 'onDownloadProgress', 'onUploadProgress', 'params', 'responseType', 'signal', 'timeout' ];

class AxiosRestCommunicationService extends RestCommunicationService {
	constructor() {
		super();

		this._instances = new Map();
		this._refreshing = null;
		this._serviceAuth = null;
	}

	async init(injector) {
		await super.init(injector);

		this._serviceAuth = this._injector.getService(LibraryClientConstants.InjectorKeys.SERVICE_AUTH);
	}

	async delete(correlationId, key, url, options) {
		return this._request(correlationId, key, options, (executor) => executor.delete(LibraryCommonUtility.formatUrl(url)));
	}

	async deleteById(correlationId, key, url, id, options) {
		return this._request(correlationId, key, options, (executor) => executor.delete(LibraryCommonUtility.formatUrlParams(url, id)));
	}

	async get(correlationId, key, url, options) {
		return this._request(correlationId, key, options, (executor) => executor.get(LibraryCommonUtility.formatUrl(url)));
	}

	async getById(correlationId, key, url, id, options) {
		return this._request(correlationId, key, options, (executor) => executor.get(LibraryCommonUtility.formatUrlParams(url, id)));
	}

	async post(correlationId, key, url, body, options) {
		return this._request(correlationId, key, options, (executor) => executor.post(LibraryCommonUtility.formatUrl(url), body));
	}

	async postById(correlationId, key, url, id, body, options) {
		return this._request(correlationId, key, options, (executor) => executor.post(LibraryCommonUtility.formatUrlParams(url, id), body));
	}

	async _create(correlationId, key, opts) {
		const config = this._config.getBackend(correlationId, key);
		let baseUrl = config.baseUrl;
		if (!baseUrl.endsWith('/'))
			baseUrl += '/';

		if (opts && opts.replacements)
			baseUrl = baseUrl.replace(/\{([^\}]+)?}/g, ($1, $2) => {
				const value = opts.replacements[$2];
				if (value === null || value === undefined)
					throw new Error(`Missing replacement '${$2}' for backend '${key}'.`);
				return encodeURIComponent(value);
			});

		const token = await this._addTokenHeader();
		const headers = {};
		if (config.apiKey)
			headers[LibraryClientConstants.Headers.AuthKeys.API] = config.apiKey;
		if (!(opts && opts.ignoreCorrelationId))
			headers[LibraryClientConstants.Headers.CorrelationId] = correlationId ? correlationId : LibraryCommonUtility.generateId();
		if (token && !(opts && opts.ignoreToken))
			headers[LibraryClientConstants.Headers.AuthKeys.AUTH] = LibraryClientConstants.Headers.AuthKeys.AUTH_BEARER + separator + token;
		headers[acceptType] = (opts?.acceptType ?? contentTypeJson);
		headers[contentType] = (opts?.contentType ?? contentTypeJson);
		if (opts && opts.headers)
			Object.assign(headers, opts.headers);

		const options = {
			baseURL: baseUrl,
			headers,
			redact: [ ...new Set([ ...(opts?.redact ?? []), LibraryClientConstants.Headers.AuthKeys.AUTH, LibraryClientConstants.Headers.AuthKeys.API ]) ]
		};
		for (const name of allowedOptions) {
			if (opts && Object.hasOwn(opts, name))
				options[name] = opts[name];
		}

		const instance = this._instance(key, config);
		return {
			instance,
			options,
			token,
			delete: (url) => instance.delete(url, options),
			get: (url) => instance.get(url, options),
			post: (url, body) => instance.post(url, body, options)
		};
	}

	_instance(key, config) {
		const cached = this._instances.get(key);
		if (cached && (cached.config === config))
			return cached.instance;

		const options = {
			allowAbsoluteUrls: false,
			timeout: config.timeout ? config.timeout : defaultTimeout,
			validateStatus: function (status) {
				return status >= 200 && status <= 503;
			}
		};
		if (config.apiKey) {
			options.adapter = [ 'fetch', 'xhr', 'http' ];
			options.maxRedirects = 0;
		}

		const instance = axios.create(options);
		instance.interceptors.response.use(
			(response) => this._interceptorSuccess(response, config),
			this._interceptorFailure.bind(this)
		);

		this._instances.set(key, { config, instance });
		return instance;
	}

	async _interceptorFailure(error) {
		// Any status codes that falls outside the range of 2xx cause this function to trigger

		// validateStatus accepts 200-503, so a 401 normally reaches _validate, not here
		if (error && error.response && error.response.status === 401)
			await this._refreshShared(LibraryCommonUtility.correlationId());

		return Promise.reject(error);
	}

	_interceptorSuccess(response, config) {
		// Any status code that lie within the range of 2xx cause this function to trigger
		const responseUrl = response?.request?.responseURL;
		if (config?.apiKey && responseUrl && response.config?.baseURL && (new URL(responseUrl).origin !== new URL(response.config.baseURL).origin))
			throw new Error('Request was redirected to another origin.');
		return response;
	}

	async _refreshShared(correlationId) {
		if (!this._refreshing) {
			this._refreshing = Promise.resolve()
				.then(() => this._requestNewToken(correlationId, true))
				.catch((err) => this._logger.exception('AxiosRestCommunicationService', '_refreshShared', err, correlationId))
				.finally(() => { this._refreshing = null; });
		}
		await this._refreshing;
	}

	async _request(correlationId, key, options, call) {
		const executor = await this._create(correlationId, key, options);
		let response = await call(executor);

		if ((response.status === 401) && !options?.noRemoteLog) {
			let token = await this._addTokenHeader();
			if (token === executor.token) {
				await this._refreshShared(correlationId);
				token = await this._addTokenHeader();
			}
			if (token && (token !== executor.token) && !options?.ignoreToken)
				response = await call(await this._create(correlationId, key, options));
		}

		return this._validate(correlationId, response, options);
	}

	_requestNewToken(correlationId, force) {
		// was this._serviceAuth.tokenUser, which no auth service defines
		return this._refreshToken(correlationId, force);
	}

	async _validate(correlationId, response, options) {
		if (response.status === 200) {
			// TODO: CRC
			// if (response.data.results && response.data.results.data) {
			// 	const dataCheck = crc32(JSON.stringify(response.data.results)).toString(16)
			// 	if (!response.data.check != dataCheck)
			// 		return this._error('AxiosRestCommunicationService', '_validate')
			// }
			return response.data;
		}

		const body = response.data;
		const message = body?.message ?? `Request failed (${response.status}).`;

		// The remote logger's own requests: logging their failure would post to the
		// logger again, and fail again, without end.
		if (options?.noRemoteLog)
			return Response.error('AxiosRestCommunicationService', '_validate', message, null, null, null, correlationId);

		// The server's message and code say why it refused. Provide error upstream.
		// Only the message: a code would add an entry to the response's errors, which forms
		// show (handleError), and apps never showed anything there for a refusal.
		return this._error('AxiosRestCommunicationService', '_validate', message, null, null, null, correlationId);
	}
}

export default AxiosRestCommunicationService;
