import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { FilesService } from '../files/files.service';
import { ResolvedSourcingIdentity } from './sourcing-identity.service';

/**
 * Lets the assistant hand over the drawings, photos and 3D models the
 * catalogue already holds (2026-12-15 — "фото пдф креслення і тд він не
 * вміє").
 *
 * The files were never the problem: production carries 567 product
 * photos, 66 PDF drawings, 61 DXF cutting files and 239 GLB models. The
 * assistant simply had no tool that could reach them, so "покажи
 * креслення 263853" was unanswerable about a file sitting two taps away
 * in the same app.
 *
 * THE MODEL NEVER SEES A URL. These are presigned links — long enough to
 * cost real tokens, and the kind of string a model will happily truncate
 * or "tidy up" into something that 404s. The tool returns names and
 * kinds, which is what an answer needs to read well, and
 * `SourcingAssistantService` lifts the URLs out of the result into
 * `AssistantReply.files` for the UI to render as real, tappable
 * attachments. See `stripUrls` there.
 */
@Injectable()
export class AssistantFileToolsService {
  private readonly logger = new Logger(AssistantFileToolsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly filesService: FilesService,
  ) {}

  /** Same key the catalogue screens use — anyone who may read a product may see its files. */
  static readonly PERMISSION = 'products:read';

  /**
   * Every file attached to a product or an assembly, grouped by what it
   * actually is rather than by the domain it was filed under.
   *
   * Grouping by extension and not by `FileDomain` is deliberate:
   * PRODUCT_DOCUMENT holds PDFs, DXFs and GLBs all mixed together (411
   * rows, measured), so the domain says where a file was uploaded, never
   * what it is. "Покажи креслення" has to find the PDF among the 3D
   * models.
   */
  async getFiles(identity: ResolvedSourcingIdentity, args: { article: string }) {
    if (!identity.permissions.has(AssistantFileToolsService.PERMISSION)) {
      return { error: `Немає доступу: потрібне право «${AssistantFileToolsService.PERMISSION}».` };
    }
    const article = (args.article ?? '').trim();
    if (!article) return { error: 'Не вказано артикул.' };

    return this.prisma.runInTenantTransaction({ companyId: identity.companyId, userId: identity.userId }, async (tx) => {
      const product = await tx.product.findFirst({
        where: { article: { equals: article, mode: 'insensitive' } },
        select: { id: true, article: true, name: true, nameUk: true },
      });
      const assembly = product
        ? null
        : await tx.assembly.findFirst({
            where: { article: { equals: article, mode: 'insensitive' } },
            select: { id: true, article: true, name: true },
          });

      if (!product && !assembly) return { error: `Артикул «${article}» не знайдено ні серед товарів, ні серед виробів.` };

      const entityType = product ? 'Product' : 'Assembly';
      const entityId = product ? product.id : assembly!.id;
      const rows = await tx.fileAsset.findMany({
        where: { entityType, entityId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        select: { id: true, originalName: true, sizeBytes: true, domain: true },
        take: FILE_CAP,
      });

      if (rows.length === 0) {
        return {
          article: product?.article ?? assembly!.article,
          name: product ? product.nameUk || product.name : assembly!.name,
          files: [],
          note: 'До цієї позиції не прикріплено жодного файла.',
        };
      }

      const files = await Promise.all(
        rows.map(async (row) => {
          const { downloadUrl } = await this.filesService.getDownloadUrl(
            { userId: identity.userId, companyId: identity.companyId },
            row.id,
          );
          return {
            name: row.originalName,
            kind: classify(row.originalName, row.domain),
            sizeKb: row.sizeBytes === null ? undefined : Math.round(Number(row.sizeBytes) / 1024),
            // Lifted out before this ever reaches the model — see the
            // class comment and `SourcingAssistantService#stripUrls`.
            url: downloadUrl,
          };
        }),
      );

      return {
        article: product?.article ?? assembly!.article,
        name: product ? product.nameUk || product.name : assembly!.name,
        isAssembly: !product,
        files,
        note: rows.length === FILE_CAP ? `Показано перші ${FILE_CAP} файлів.` : undefined,
      };
    });
  }
}

/** More than this on one part is a sign of a mess, not of thoroughness, and every row costs a presign round trip. */
const FILE_CAP = 15;

/**
 * What a file IS, in the words someone would use asking for it.
 *
 * Extension first, domain only as the fallback: the extension is what
 * actually determines whether something opens as a drawing or a model,
 * and the domains are too coarse to tell them apart.
 */
function classify(originalName: string, domain: string): string {
  const lower = originalName.toLowerCase();
  if (/\.(jpe?g|png|webp|gif)$/.test(lower)) return 'фото';
  if (lower.endsWith('.pdf')) return 'креслення PDF';
  if (lower.endsWith('.dxf')) return 'DXF для розкрою';
  if (lower.endsWith('.glb') || lower.endsWith('.gltf')) return '3D-модель';
  if (lower.endsWith('.step') || lower.endsWith('.stp')) return '3D STEP';
  if (/\.(xlsx?|csv)$/.test(lower)) return 'таблиця';
  return domain.toLowerCase().includes('photo') ? 'фото' : 'файл';
}
