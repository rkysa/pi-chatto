import { createApi, type Api, type MessageAttachmentInfo } from "@chatto/client";
import { createAssetUploadAPI } from "@chatto/client/api/assetUploads";
import { connectEndpoint } from "@chatto/client/api/connect";
import { MessageService, RoomService } from "@chatto/client/types";
import { Code } from "@connectrpc/connect";
import type { Account } from "./account.ts";
import { describeError, isConnectError } from "./chatto-server.ts";
import type { FileInfo } from "./file-info.ts";

const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const LIST_LIMIT = 50;

export interface SharedFile extends FileInfo {
  id: string;
  messageId: string;
}

export interface FilePlace {
  roomId: string;
  threadRootId?: string;
}

export interface MessagePlace {
  roomId: string;
  messageId: string;
}

export interface OutgoingFiles extends FilePlace {
  inReplyToId?: string;
  body?: string;
  files: File[];
}

export interface FileServer {
  /** The most recent files of a room or thread. */
  listFiles(place: FilePlace, signal?: AbortSignal): Promise<SharedFile[]>;
  messageFiles(place: MessagePlace, signal?: AbortSignal): Promise<SharedFile[]>;
  readFile(roomId: string, file: SharedFile, signal?: AbortSignal): Promise<Uint8Array>;
  sendFiles(message: OutgoingFiles, signal?: AbortSignal): Promise<{ messageId: string }>;
}

const sharedFiles = (messageId: string, attachments: readonly MessageAttachmentInfo[] = []): SharedFile[] =>
  attachments.map(attachment => ({ ...attachment, messageId }));

export function uploadError(error: unknown): Error {
  const text = isConnectError(error) && error.code === Code.PermissionDenied
    ? "The bot may not send files here. It needs the message.attach permission, for this room or for direct messages."
    : describeError(error);
  return new Error(text, { cause: error });
}

export class ChattoFileServer implements FileServer {
  readonly #api: Api;
  readonly #uploads: ReturnType<typeof createAssetUploadAPI>;

  constructor({ serverUrl, apiKey }: Account) {
    this.#api = createApi({ serverUrl, apiKey });
    this.#uploads = createAssetUploadAPI({ baseUrl: connectEndpoint(serverUrl), bearerToken: apiKey });
  }

  async listFiles({ roomId, threadRootId }: FilePlace, signal?: AbortSignal): Promise<SharedFile[]> {
    if (threadRootId) {
      const { messages } = await this.#api.readThread({ roomId, threadRootId }, { signal });
      return messages.flatMap(({ id, attachments }) => sharedFiles(id, attachments)).reverse().slice(0, LIST_LIMIT);
    }
    const { attachments: roomAttachments } = await this.#api.service(RoomService).listRoomAttachments({ roomId, page: { limit: LIST_LIMIT } }, { signal });
    return roomAttachments.flatMap(({ attachment, messageEventId, description }) => {
      if (!attachment) { return []; }
      const { id, filename, contentType, width, height } = attachment;
      return [{ id, messageId: messageEventId, filename, contentType, width, height, ...(description ? { description } : {}) }];
    });
  }

  async messageFiles({ roomId, messageId }: MessagePlace, signal?: AbortSignal): Promise<SharedFile[]> {
    const message = await this.#api.getMessage({ roomId, messageId }, { signal });
    if (!message) { throw new Error("That message does not exist, or it was deleted"); }
    return sharedFiles(messageId, message.attachments);
  }

  async readFile(roomId: string, { id }: SharedFile, signal?: AbortSignal): Promise<Uint8Array> {
    const { data } = await this.#api.readAttachment({ roomId, attachmentId: id }, { signal, maxBytes: MAX_DOWNLOAD_BYTES });
    return data;
  }

  async sendFiles({ roomId, threadRootId, inReplyToId, body = "", files }: OutgoingFiles, signal?: AbortSignal): Promise<{ messageId: string }> {
    const attachmentAssetIds: string[] = [];
    for (const file of files) {
      signal?.throwIfAborted();
      const { assetId } = await this.#uploads.uploadAttachment({ roomId, file }).catch(error => { throw uploadError(error); });
      attachmentAssetIds.push(assetId);
    }
    signal?.throwIfAborted();
    const { message } = await this.#api.service(MessageService).createMessage({
      roomId, body, attachmentAssetIds,
      ...(threadRootId ? { threadRootEventId: threadRootId } : {}),
      ...(inReplyToId ? { inReplyTo: inReplyToId } : {}),
    });
    return { messageId: message?.id ?? "" };
  }
}
