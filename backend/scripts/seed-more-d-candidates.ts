import { PrismaClient } from '@prisma/client';

const CANDIDATES = [
  { name: 'Спецтех (СТО/ТІР Сервіс)', region: 'Тернопільська область', location: 'с. Байківці, Тернопільський р-н', phone: '+380971306157', email: null, website: 'https://sbt.te.ua', whatTheyDo: 'Виконує токарні роботи по металу на замовлення в рамках СТО для вантажної та легкової техніки.' },
  { name: 'Metal CNC', region: 'Львівська область', location: 'м. Львів, вул. Шевченка, 313-Д', phone: null, email: 'metalcnclviv@gmail.com', website: 'https://www.metal-cnc.com.ua', whatTheyDo: 'Токарна обробка (проточка циліндрів/конусів, розточка, канавки, фаски) та ЧПУ-фрезерування за кресленнями замовника.' },
  { name: 'Мотор Сервіс Львів', region: 'Львівська область', location: 'м. Львів, вул. Пасічна, 127', phone: '+380966000593', email: 'info@motor-service.lviv.ua', website: 'https://motor-service.lviv.ua', whatTheyDo: 'Токарні, фрезерні, координатно-розточувальні та шліфувальні роботи по металу на замовлення.' },
  { name: 'Техно-Смарт ЛТД', region: 'Тернопільська область', location: 'м. Тернопіль', phone: '+380501070110', email: null, website: null, whatTheyDo: 'Токарно-фрезерні роботи, лазерна різка листового металу та труб, згинання металу на замовлення.' },
  { name: 'Ukrmachining', region: 'Дніпропетровська область', location: 'м. Дніпро, вул. Щепкіна, 53', phone: '+380500601588', email: 'office@ukrmachining.com.ua', website: 'https://ukrmachining.com.ua', whatTheyDo: 'Виконання токарних робіт будь-якої складності, фрезерування та розкрій металу на замовлення.' },
  { name: 'Tempal', region: 'м. Київ', location: 'м. Київ, просп. Леся Курбаса, 2-Б', phone: '+380935701395', email: 'info@tempal.com.ua', website: 'https://www.tempal.com.ua', whatTheyDo: 'Токарна та фрезерна механічна обробка металевих деталей на ЧПУ-верстатах за кресленнями.' },
  { name: 'MetallPro', region: 'Дніпропетровська область', location: 'м. Дніпро, вул. Академіка Белелюбського, 14а', phone: '+380983890868', email: 'metallpro.ua@gmail.com', website: 'https://metallpro.com.ua', whatTheyDo: 'Виготовлення металевих деталей на замовлення за кресленнями: токарні, фрезерні та шліфувальні роботи.' },
  { name: 'Станпостач', region: 'Дніпропетровська область', location: 'м. Дніпро, вул. Белелюбського, 2', phone: '+380973633111', email: 'stanpostach@gmail.com', website: 'https://stanpostach.com.ua', whatTheyDo: 'Токарно-фрезерні роботи на ЧПУ-верстатах Hurco: виготовлення валів, шестерень та інших деталей на замовлення.' },
  { name: 'RHT Україна (ТОВ «ТД «Роллінг Хай-Тек»)', region: 'Запорізька область', location: 'м. Запоріжжя, вул. Новобудов, 7', phone: '+380678880756', email: 'rollinghitech@gmail.com', website: 'https://obrabotka-metalla.com.ua', whatTheyDo: 'Токарні роботи на ЧПУ-верстатах, виготовлення деталей, шпильок та валів за кресленнями, приймає замовлення з усієї України.' },
];

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();
  const company = await prisma.company.findUnique({ where: { slug: '131313' } });
  if (!company) { console.error('Company not found'); process.exit(1); }
  const category = await prisma.sourcingCategory.findFirst({ where: { companyId: company.id, code: 'D' } });
  if (!category) { console.error('Category D not found'); process.exit(1); }

  console.log(`Target: ${company.name}, category D = ${category.id}`);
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
