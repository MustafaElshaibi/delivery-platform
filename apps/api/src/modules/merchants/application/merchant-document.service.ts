import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { FileQueries } from '../../files/files.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { cleanText, merchantAllows } from '../domain/merchant-rules.js';
import type { MerchantDocumentTypeValue } from '../domain/store-types.js';
import { MembershipAccess, merchantNotFound } from './membership-access.js';
import { StoreService } from './store.service.js';

export type MerchantDocumentStatusValue = 'SUBMITTED' | 'ACCEPTED' | 'REJECTED';

export interface MerchantDocumentView {
  id: string;
  merchantId: string;
  type: MerchantDocumentTypeValue;
  status: MerchantDocumentStatusValue;
  fileName: string | null;
  contentType: string;
  sizeBytes: number;
  reviewReason: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
}

/** A merchant member (their OWNER role is checked) or platform staff (merchants.manage). */
export type DocumentActor = {
  principal: Principal;
  ctx: RequestContext;
  asPlatformStaff: boolean;
};

type Row = {
  id: string;
  merchantId: string;
  fileId: string;
  type: MerchantDocumentTypeValue;
  status: MerchantDocumentStatusValue;
  reviewReason: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
};

const documentNotFound = () =>
  new DomainError('NOT_FOUND', 'DOCUMENT_NOT_FOUND', 'Document not found.');

/**
 * Merchant verification documents (T-MERCHANT-005, D-022). The merchant's OWNERs and platform
 * staff upload and read them; staff review each one. Documents are never changed or removed: a
 * replacement is a new document. No review is required to activate a merchant yet.
 */
@Injectable()
export class MerchantDocumentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: MembershipAccess,
    private readonly files: FileQueries,
    private readonly audit: AuditLogService,
    private readonly stores: StoreService,
  ) {}

  /** Controllers require merchants.manage before passing `asPlatformStaff`. */
  private async authorize(merchantId: string, actor: DocumentActor, write: boolean) {
    if (!actor.asPlatformStaff) {
      await this.access.forMerchant(actor.principal, merchantId, 'documents.manage', {
        write,
      });
      return;
    }
    const merchant = await this.prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { status: true },
    });
    if (!merchant) throw merchantNotFound();
    // Staff keep read access to every merchant; a rejected one takes no new documents.
    if (write && !merchantAllows(merchant.status, false)) {
      throw new DomainError('FORBIDDEN', 'MERCHANT_NOT_ACTIVE', 'This merchant is not active.');
    }
  }

  /** Nobody judges their own merchant's papers, whatever platform role they also hold. */
  private async refuseOwnReview(
    tx: Pick<PrismaService, 'merchantMember'>,
    merchantId: string,
    userId: string,
  ): Promise<void> {
    const own = await tx.merchantMember.count({
      where: { merchantId, userId, status: 'ACTIVE' },
    });
    if (own) {
      throw new DomainError(
        'FORBIDDEN',
        'MERCHANT_DOCUMENT_SELF_REVIEW',
        "You cannot review your own merchant's documents.",
      );
    }
  }

  async list(merchantId: string, actor: DocumentActor): Promise<MerchantDocumentView[]> {
    await this.authorize(merchantId, actor, false);
    const rows = await this.prisma.merchantDocument.findMany({
      where: { merchantId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    return this.views(rows);
  }

  async attach(
    merchantId: string,
    input: { fileId: string; type: MerchantDocumentTypeValue },
    actor: DocumentActor,
  ): Promise<MerchantDocumentView> {
    await this.authorize(merchantId, actor, true);
    const userId = actor.principal.userId;
    if (!(await this.files.isAttachable('MERCHANT_DOCUMENT', input.fileId, userId))) {
      throw new DomainError(
        'RULE_VIOLATION',
        'FILE_NOT_ATTACHABLE',
        'Upload a merchant document first, then attach your own finished upload.',
      );
    }
    const row = await this.prisma.$transaction(async (tx) => {
      // skipDuplicates: a file belongs to one document, also under concurrent requests.
      const [created] = await tx.merchantDocument.createManyAndReturn({
        data: [{ merchantId, fileId: input.fileId, type: input.type, uploadedById: userId }],
        skipDuplicates: true,
      });
      if (!created) {
        throw new DomainError(
          'CONFLICT',
          'DOCUMENT_ALREADY_ATTACHED',
          'This file is already a document.',
        );
      }
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'merchant.document_added',
          resourceType: 'merchant_document',
          resourceId: created.id,
          requestId: actor.ctx.requestId ?? null,
          metadata: { merchantId, type: input.type, byStaff: actor.asPlatformStaff },
        },
        tx,
      );
      return created;
    });
    return (await this.views([row]))[0]!;
  }

  /** A 5-minute URL. Staff access is exceptional access and audited (D-023). */
  async download(merchantId: string, documentId: string, actor: DocumentActor) {
    await this.authorize(merchantId, actor, false);
    const doc = await this.prisma.merchantDocument.findFirst({
      where: { id: documentId, merchantId },
    });
    if (!doc) throw documentNotFound();
    const link = await this.files.privateDownload('MERCHANT_DOCUMENT', doc.fileId);
    if (actor.asPlatformStaff) {
      await this.audit.record({
        actorType: 'USER',
        actorId: actor.principal.userId,
        action: 'merchant.document_viewed',
        resourceType: 'merchant_document',
        resourceId: doc.id,
        requestId: actor.ctx.requestId ?? null,
        metadata: { merchantId },
      });
    }
    return link;
  }

  /** Staff only. One decision per document, with a reason; it cannot be changed. */
  async review(
    merchantId: string,
    documentId: string,
    input: { decision: 'ACCEPTED' | 'REJECTED'; reason: string },
    actor: DocumentActor,
  ): Promise<MerchantDocumentView> {
    const reason = cleanText(input.reason, 'reason', 3, 500);
    const row = await this.prisma.$transaction(async (tx) => {
      await this.refuseOwnReview(tx, merchantId, actor.principal.userId);
      const { count } = await tx.merchantDocument.updateMany({
        where: { id: documentId, merchantId, status: 'SUBMITTED' },
        data: {
          status: input.decision,
          reviewReason: reason,
          reviewedById: actor.principal.userId,
          reviewedAt: new Date(),
        },
      });
      const doc = await tx.merchantDocument.findFirst({ where: { id: documentId, merchantId } });
      if (!doc) throw documentNotFound();
      if (count !== 1) {
        throw new DomainError(
          'CONFLICT',
          'DOCUMENT_ALREADY_REVIEWED',
          'This document was already reviewed.',
        );
      }
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'merchant.document_reviewed',
          resourceType: 'merchant_document',
          resourceId: doc.id,
          requestId: actor.ctx.requestId ?? null,
          metadata: { merchantId, decision: input.decision, reason },
        },
        tx,
      );
      return doc;
    });
    return (await this.views([row]))[0]!;
  }

  /**
   * Staff only. Withdraws an acceptance (a document that turned out wrong or no longer valid):
   * ACCEPTED → REJECTED, once. When it was the merchant's last accepted document of its type,
   * open branches that require it are paused and cannot reopen; a regulated type also refuses new
   * orders. The original decision stays in the audit log.
   */
  async withdrawAcceptance(
    merchantId: string,
    documentId: string,
    reason: string,
    actor: DocumentActor,
  ): Promise<MerchantDocumentView & { pausedBranches: number }> {
    const why = cleanText(reason, 'reason', 3, 500);
    const { row, paused } = await this.prisma.$transaction(async (tx) => {
      // Serialises with opening a branch (StoreService) and with another withdrawal.
      await tx.$queryRaw`SELECT 1 FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
      await this.refuseOwnReview(tx, merchantId, actor.principal.userId);
      const { count } = await tx.merchantDocument.updateMany({
        where: { id: documentId, merchantId, status: 'ACCEPTED' },
        data: {
          status: 'REJECTED',
          reviewReason: why,
          reviewedById: actor.principal.userId,
          reviewedAt: new Date(),
        },
      });
      const doc = await tx.merchantDocument.findFirst({ where: { id: documentId, merchantId } });
      if (!doc) throw documentNotFound();
      if (count !== 1) {
        throw new DomainError(
          'CONFLICT',
          'DOCUMENT_NOT_ACCEPTED',
          'Only an accepted document can be withdrawn.',
        );
      }
      const left = await tx.merchantDocument.count({
        where: { merchantId, type: doc.type, status: 'ACCEPTED' },
      });
      const paused = left
        ? 0
        : await this.stores.pauseForMissingDocument(tx, merchantId, doc.type, actor, doc.id);
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'merchant.document_acceptance_withdrawn',
          resourceType: 'merchant_document',
          resourceId: doc.id,
          requestId: actor.ctx.requestId ?? null,
          metadata: { merchantId, reason: why, pausedBranches: paused },
        },
        tx,
      );
      return { row: doc, paused };
    });
    return { ...(await this.views([row]))[0]!, pausedBranches: paused };
  }

  private async views(rows: Row[]): Promise<MerchantDocumentView[]> {
    const facts = await this.files.facts(
      'MERCHANT_DOCUMENT',
      rows.map((r) => r.fileId),
    );
    return rows.map((r) => {
      const file = facts.get(r.fileId);
      return {
        id: r.id,
        merchantId: r.merchantId,
        type: r.type,
        status: r.status,
        fileName: file?.originalName ?? null,
        contentType: file?.contentType ?? '',
        sizeBytes: file?.sizeBytes ?? 0,
        reviewReason: r.reviewReason,
        reviewedAt: r.reviewedAt,
        createdAt: r.createdAt,
      };
    });
  }
}
