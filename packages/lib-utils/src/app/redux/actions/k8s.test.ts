import { setUtilsConfig } from '../../../config';
import type { K8sResourceListResult } from '../../../k8s/k8s-resource';
import { k8sGetResource, k8sListResource } from '../../../k8s/k8s-resource';
import { k8sWatch } from '../../../k8s/k8s-utils';
import type { K8sModelCommon, K8sResourceCommon } from '../../../types/k8s';
import type { DispatchWithThunk } from '../../../types/redux';
import { loaded, stopK8sWatch, stopWatchK8s, watchK8sList, watchK8sObject } from './k8s';

jest.mock('../../../k8s/k8s-resource', () => ({
  k8sGetResource: jest.fn(),
  k8sListResource: jest.fn(),
}));
jest.mock('../../../k8s/k8s-utils', () => ({ k8sWatch: jest.fn() }));

const model: K8sModelCommon = { apiVersion: 'v1', kind: 'Pod', plural: 'pods', namespaced: true };
const id = 'pods';
const dispatch = jest.fn();
const getState = jest.fn();
const startList = () => watchK8sList(id, {}, model)(dispatch as DispatchWithThunk, getState);
const startObject = () =>
  watchK8sObject(id, 'pod', '', {}, model)(dispatch as DispatchWithThunk, getState);
const stop = () => stopK8sWatch(id)(dispatch);
const list = (name: string, resourceVersion: string): K8sResourceListResult<K8sResourceCommon> => ({
  apiVersion: 'v1',
  items: [{ metadata: { name } }],
  metadata: { resourceVersion, continue: '' },
});
const settings = { host: 'ws://localhost', subProtocols: [] };
const wsAppSettings = jest.fn(async () => settings);
const { k8sWatch: realK8sWatch } = jest.requireActual<{ k8sWatch: typeof k8sWatch }>(
  '../../../k8s/k8s-utils',
);

beforeAll(() => {
  setUtilsConfig({ appFetch: jest.fn(), wsAppSettings });
});

beforeEach(() => {
  jest.useFakeTimers();
  jest.mocked(k8sWatch).mockReturnValue({
    destroy: jest.fn(),
    onClose: jest.fn().mockReturnThis(),
    onDestroy: jest.fn().mockReturnThis(),
    onBulkMessage: jest.fn().mockReturnThis(),
  } as unknown as ReturnType<typeof k8sWatch>);
});

afterEach(() => {
  stop();
  stop();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test.each([true, false])(
  'ignores a stale list response (stale resolves first: %s)',
  async (staleFirst) => {
    const fresh = list('fresh', '2');
    let resolveStale!: (response: ReturnType<typeof list>) => void;
    let resolveFresh!: (response: ReturnType<typeof list>) => void;
    jest
      .mocked(k8sListResource)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFresh = resolve;
        }),
      );

    startList();
    stop();
    startList();
    startList();
    dispatch.mockClear();

    if (staleFirst) {
      resolveStale(list('stale', '1'));
      await jest.advanceTimersByTimeAsync(0);
      resolveFresh(fresh);
    } else {
      resolveFresh(fresh);
      await jest.advanceTimersByTimeAsync(0);
      resolveStale(list('stale', '1'));
    }
    await jest.advanceTimersByTimeAsync(0);

    expect(dispatch.mock.calls).toEqual([[loaded(id, fresh.items)]]);
    expect(k8sWatch).toHaveBeenCalledTimes(1);
    expect(k8sWatch).toHaveBeenCalledWith(model, { resourceVersion: '2' }, expect.anything());
    stop();
    expect(dispatch).toHaveBeenCalledTimes(1);
    stop();
    expect(dispatch).toHaveBeenLastCalledWith(stopWatchK8s(id));
  },
);

test('a stale list rejection publishes no error and schedules no retry', async () => {
  let rejectStale!: (reason: Error) => void;
  jest
    .mocked(k8sListResource)
    .mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectStale = reject;
      }),
    )
    .mockResolvedValueOnce(list('fresh', '2'));

  startList();
  stop();
  startList();
  await jest.advanceTimersByTimeAsync(0);
  dispatch.mockClear();
  rejectStale(new Error('stale request'));
  await jest.advanceTimersByTimeAsync(0);

  expect(dispatch).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test('a stopped object watch ignores its pending GET', async () => {
  let resolveGet!: (resource: K8sResourceCommon) => void;
  jest.mocked(k8sGetResource).mockReturnValueOnce(
    new Promise((resolve) => {
      resolveGet = resolve;
    }),
  );

  startObject();
  stop();
  dispatch.mockClear();
  resolveGet({ metadata: { name: 'pod' } });
  await jest.advanceTimersByTimeAsync(0);

  expect(dispatch).not.toHaveBeenCalled();
});

test('final unsubscribe clears the replacement poller when the start dispatch restarts the watch', () => {
  jest.mocked(k8sGetResource).mockResolvedValueOnce({});
  dispatch.mockImplementationOnce(() => {
    stop();
    startObject();
  });

  startObject();
  expect(jest.getTimerCount()).toBe(1);
  stop();
  expect(jest.getTimerCount()).toBe(0);
});

test('final unsubscribe destroys the replacement socket when the initial GET restarts the watch', () => {
  const replacementSocket = {
    destroy: jest.fn(),
    onBulkMessage: jest.fn().mockReturnThis(),
  };
  jest
    .mocked(k8sWatch)
    .mockReturnValueOnce(replacementSocket as unknown as ReturnType<typeof k8sWatch>);
  jest
    .mocked(k8sGetResource)
    .mockImplementationOnce(async () => {
      stop();
      startObject();
      return {};
    })
    .mockResolvedValueOnce({});

  startObject();
  stop();

  expect(replacementSocket.destroy).toHaveBeenCalledTimes(1);
  expect(k8sWatch).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

test.each(['list', 'object'])(
  'stopping the %s watch from wsAppSettings prevents socket creation',
  async (kind) => {
    const socket = { close: jest.fn() };
    const createSocket = jest
      .spyOn(window, 'WebSocket')
      .mockImplementation(() => socket as unknown as WebSocket);
    jest.mocked(k8sWatch).mockImplementationOnce(realK8sWatch);
    wsAppSettings.mockImplementationOnce(async () => {
      stop();
      return settings;
    });

    if (kind === 'list') {
      jest.mocked(k8sListResource).mockResolvedValueOnce(list('pod', '1'));
      startList();
    } else {
      jest.mocked(k8sGetResource).mockResolvedValueOnce({});
      startObject();
    }
    await jest.advanceTimersByTimeAsync(0);

    expect(wsAppSettings).toHaveBeenCalled();
    expect(createSocket).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  },
);

test('replacing an object watch from wsAppSettings keeps the replacement socket registered', async () => {
  const socket = { close: jest.fn() };
  const createSocket = jest
    .spyOn(window, 'WebSocket')
    .mockImplementation(() => socket as unknown as WebSocket);
  jest.mocked(k8sWatch).mockImplementationOnce(realK8sWatch).mockImplementationOnce(realK8sWatch);
  jest.mocked(k8sGetResource).mockResolvedValueOnce({}).mockResolvedValueOnce({});
  wsAppSettings.mockImplementationOnce(async () => {
    stop();
    startObject();
    return settings;
  });

  startObject();
  await jest.advanceTimersByTimeAsync(0);
  stop();

  expect(createSocket).toHaveBeenCalledTimes(1);
  expect(socket.close).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});
