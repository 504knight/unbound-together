/** Binary protobuf envelopes for the WebSocket (docs/protocol/v1.md). */
import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { EnvelopeSchema, type Envelope } from './gen/unbound/v1/envelope_pb.ts';

export const PROTOCOL_MAJOR = 1;
export type { Envelope };

export function encode(env: Envelope): Uint8Array {
	return toBinary(EnvelopeSchema, env);
}

/** The envelope, or null if the bytes are not a valid one. */
export function decode(bytes: Uint8Array): Envelope | null {
	try {
		return fromBinary(EnvelopeSchema, bytes);
	} catch {
		return null;
	}
}
