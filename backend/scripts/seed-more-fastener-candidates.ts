import { PrismaClient } from '@prisma/client';

const CANDIDATES = [
  { categoryCode: 'A', name: 'ТОВ «Диамир»', region: 'Харківська обл.', location: 'Харків, пр. Льва Ландау, 151В', phone: '+380980827511', email: 'diamir.tov@gmail.com', website: 'https://diamir.kh.ua', whatTheyDo: "Кріплення гуртом з 2011 р., прозорі ціни за кг/шт прямо на сторінках товару (напр. болт М10х70 від 115грн/кг при замовленні від 25 кг)." },
  { categoryCode: 'A', name: 'КСК МЕТИЗ', region: 'Київська обл.', location: 'Київ, вул. Якова Гніздовського, 1, оф. 314', phone: '+380445023233', email: 'metizkin@ukr.net', website: 'https://tk-ksk.com', whatTheyDo: 'Кріплення та такелаж з поштучними цінами й гуртовими знижками — найнижча знайдена ціна на болт М12х120 (11.69 грн/шт).' },
  { categoryCode: 'A', name: 'ТОВ «Гвинт-ОК»', region: 'Харківська обл.', location: 'Харків, вул. Молодіжна, 69', phone: '+380633417884', email: null, website: 'https://gvyntok.com', whatTheyDo: 'Гуртова й роздрібна торгівля кріпленням, включно з оригінальними шайбами Nord-Lock за артикулами — прозорий каталог цін навіть на спецпозиції.' },
];

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();
  const company = await prisma.company.findUnique({ where: { slug: '131313' } });
  if (!company) { console.error('Company not found'); process.exit(1); }
  const category = await prisma.sourcingCategory.findFirst({ where: { companyId: company.id, code: 'A' } });
  if (!category) { console.error('Category A not found'); process.exit(1); }

  console.log(`Target: ${company.name}, category A = ${category.id}`);
  if (!apply) { console.log('Dry run — rerun with --apply'); await prisma.$disconnect(); return; }

  let created = 0;
  for (const c of CANDIDATES) {
    const existing = await prisma.sourcingCandidateSupplier.findFirst({ where: { companyId: company.id, categoryId: category.id, name: c.name } });
    if (existing) continue;
    const row = await prisma.sourcingCandidateSupplier.create({
      data: { companyId: company.id, categoryId: category.id, name: c.name, region: c.region, location: c.location, phone: c.phone, email: c.email, website: c.website, whatTheyDo: c.whatTheyDo, source: 'web_search' },
    });
    await prisma.sourcingOutreach.create({ data: { companyId: company.id, candidateSupplierId: row.id, status: 'NOT_CONTACTED' } });
    created++;
  }
  console.log(`Created ${created} candidates.`);
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
