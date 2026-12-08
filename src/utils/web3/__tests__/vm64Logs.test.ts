import {
  findQrlVm64Log,
  requestQrlVm64Logs,
} from '../vm64Logs';

const ADDRESS = `Q${'1'.repeat(128)}`;
const LEGACY_Q40 = `Q${'1'.repeat(40)}`;
const BLOCK_HASH = `0x${'22'.repeat(64)}`;
const TRANSACTION_HASH = `0x${'33'.repeat(64)}`;
// A Keccak-512 event signature fills the whole 64-byte topic.
const EVENT_TOPIC = `0x${'44'.repeat(64)}`;

describe('VM64 log RPC boundary', () => {
  it('preserves the send receiver and every returned log without copying', async () => {
    const logs: unknown[] = [null, 7, { extra: true }, []];
    const requestManager = Object.assign([], {
      logs,
      send() { return this.logs; },
    });
    const web3 = Object.assign([], { requestManager });
    await expect(requestQrlVm64Logs(web3, {
      blockHash: BLOCK_HASH,
      address: ADDRESS,
      topic: EVENT_TOPIC,
    })).resolves.toBe(logs);
  });

  it.each([null, {}, { requestManager: null }, { requestManager: { send: 7 } }])(
    'keeps the unsupported request manager failure for %p',
    async (web3) => {
      await expect(requestQrlVm64Logs(web3, {
        blockHash: BLOCK_HASH,
        address: ADDRESS,
        topic: EVENT_TOPIC,
      })).rejects.toThrow('Web3 request manager does not support send()');
    },
  );

  it('keeps the malformed RPC result failure', async () => {
    await expect(requestQrlVm64Logs({ requestManager: { send: () => null } }, {
      blockHash: BLOCK_HASH,
      address: ADDRESS,
      topic: EVENT_TOPIC,
    })).rejects.toThrow('qrl_getLogs returned a malformed result');
  });

  it('bypasses the legacy SDK filter validator with one exact 64-byte topic', async () => {
    const send = jest.fn(() => Promise.resolve([]));
    const web3 = { requestManager: { send } };

    await expect(
      requestQrlVm64Logs(web3, {
        blockHash: BLOCK_HASH,
        address: ADDRESS,
        topic: EVENT_TOPIC.toUpperCase().replace('0X', '0x'),
      }),
    ).resolves.toEqual([]);
    expect(send).toHaveBeenCalledWith({
      method: 'qrl_getLogs',
      params: [
        {
          blockHash: BLOCK_HASH,
          address: ADDRESS,
          topics: [EVENT_TOPIC],
        },
      ],
    });
  });

  it('fails closed before RPC on 32-byte topics, Q+40, and block hashes that are not 64 bytes', async () => {
    const send = jest.fn(() => Promise.resolve([]));
    const web3 = { requestManager: { send } };

    await expect(
      requestQrlVm64Logs(web3, {
        blockHash: BLOCK_HASH,
        address: ADDRESS,
        topic: `0x${'44'.repeat(32)}`,
      }),
    ).rejects.toThrow('exact 64-byte topic');
    await expect(
      requestQrlVm64Logs(web3, {
        blockHash: BLOCK_HASH,
        address: LEGACY_Q40,
        topic: EVENT_TOPIC,
      }),
    ).rejects.toThrow('QIP-55');
    for (const blockHash of ['0x22', `0x${'22'.repeat(32)}`, `0x${'22'.repeat(65)}`]) {
      await expect(
        requestQrlVm64Logs(web3, {
          blockHash,
          address: ADDRESS,
          topic: EVENT_TOPIC,
        }),
      ).rejects.toThrow('64-byte block hash');
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('selects only the exact transaction, contract, and 64-byte signature', () => {
    const addressTopic = `0x${'55'.repeat(64)}`;
    const exact = {
      transactionHash: TRANSACTION_HASH,
      address: ADDRESS,
      topics: [EVENT_TOPIC, addressTopic],
    };
    const logs = [
      { ...exact, transactionHash: `0x${'66'.repeat(64)}` },
      { ...exact, transactionHash: TRANSACTION_HASH.slice(0, 66) },
      { ...exact, address: `Q${'2'.repeat(128)}` },
      { ...exact, topics: [`0x${'44'.repeat(32)}`, addressTopic] },
      // The Keccak-256 signature padded the way the previous network did.
      { ...exact, topics: [`0x${'44'.repeat(32)}${'00'.repeat(32)}`, addressTopic] },
      exact,
    ];

    expect(
      findQrlVm64Log(logs, {
        transactionHash: TRANSACTION_HASH,
        address: ADDRESS,
        topic: EVENT_TOPIC,
      }),
    ).toBe(exact);
  });
});
