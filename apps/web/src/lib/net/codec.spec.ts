import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { decode, encode } from './codec';
import { EnvelopeSchema } from './gen/unbound/v1/envelope_pb';
import { PlayerStateUpdateSchema } from './gen/unbound/v1/overworld_pb';
import { BattleInputSchema, BattleStartSchema } from './gen/unbound/v1/battle_pb';

// Shared with apps/server/internal/pb/codec_test.go: both languages must agree.
const GOLDEN = '08012080d0eab6b733f2010f08031001180c20092804300138d804';
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const golden = () =>
	create(EnvelopeSchema, {
		protocolVersion: 1,
		sentAtMs: 1767225600000n,
		payload: {
			case: 'playerState',
			value: create(PlayerStateUpdateSchema, {
				mapGroup: 3,
				mapNum: 1,
				x: 12,
				y: 9,
				facing: 4,
				movement: 1,
				frame: 600
			})
		}
	});

describe('codec', () => {
	it('encodes exactly the bytes the Go server does', () => {
		expect(hex(encode(golden()))).toBe(GOLDEN);
	});

	it('round-trips an envelope', () => {
		const env = golden();
		env.seq = 3n;
		expect(decode(encode(env))).toEqual(env);
	});

	it('a BattleInput and a BattleStart round-trip', () => {
		const input = create(EnvelopeSchema, {
			protocolVersion: 1,
			payload: {
				case: 'battleInput',
				value: create(BattleInputSchema, { battleId: 'b1', firstFrame: 120, keys: [1, 0, 0x10001] })
			}
		});
		expect(decode(encode(input))).toEqual(input);
		const start = create(EnvelopeSchema, {
			protocolVersion: 1,
			payload: {
				case: 'battleStart',
				value: create(BattleStartSchema, {
					battleId: 'b1',
					index: 0,
					count: 1,
					totalSize: 3,
					sha256: new Uint8Array(32).fill(7),
					epochMs: 1767225600000n,
					data: new Uint8Array([1, 2, 3])
				})
			}
		});
		expect(decode(encode(start))).toEqual(start);
	});

	it('returns null for bytes that are not an envelope', () => {
		expect(decode(new Uint8Array([0xff, 0xff, 0xff]))).toBeNull();
	});
});
