/**
 * One-time seed (2026-11-11) — "пошукай ще постачальників і наповни ними
 * додаток... наша задача знайти постачальників з меншими цінами". Real
 * web research (not fabricated) across all 10 existing sourcing
 * categories, deliberately skipping every company already in the
 * database, prioritizing smaller/regional/direct-manufacturer options
 * likely to undercut the already-listed bigger/established ones. Same
 * shape and idempotency rule (skip by companyId+categoryId+name) as
 * `seed-sourcing-bot-data.ts`'s own candidate-insertion step.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register scripts/seed-additional-sourcing-candidates.ts            # dry run
 *   npx ts-node -r tsconfig-paths/register scripts/seed-additional-sourcing-candidates.ts --apply     # actually writes
 *
 * Run with DATABASE_URL pointed at MIGRATION_DATABASE_URL (RLS-bypassing
 * superuser connection), same convention as every other one-off backfill
 * this session.
 */
import { PrismaClient } from '@prisma/client';

interface SeedCandidate {
  categoryCode: string;
  name: string;
  region: string | null;
  location: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  whatTheyDo: string;
}

const CANDIDATES: SeedCandidate[] = [
  // A — Метизи
  { categoryCode: 'A', name: 'Магазин «Автоболт»', region: 'Хмельницька обл.', location: 'Хмельницький, Старокостянтинівське шосе, 7Б', phone: '+380677957333', email: 'avtobolt@gmail.com', website: null, whatTheyDo: 'Магазин кріплення в Хмельницькому (болти, гвинти, гайки, шайби, шпильки DIN/ISO) — локальний постачальник прямо в місті власного виробництва, менша логістика.' },
  { categoryCode: 'A', name: 'Металан Груп', region: null, location: 'Київ, просп. Георгія Нарбута 5 / Харків, вул. Киргизька 19Н', phone: '+380503550920', email: 'metalan.info@gmail.com', website: 'https://metalan.kh.ua/', whatTheyDo: 'Гуртовий постачальник болтів DIN 933, шайб DIN 125, саморізів — цінник орієнтований на дрібний і великий опт.' },
  { categoryCode: 'A', name: 'Теплоарматура', region: null, location: 'Київ (власні склади також у Дніпрі, Запоріжжі, Львові, Одесі, Харкові)', phone: '+380443531033', email: null, website: 'https://b2b.teploarmatura.com/metizi/', whatTheyDo: 'Дистриб\'ютор кріплення (болти, гайки, шайби, анкери, шпильки, дюбелі) з власними складами по регіонах України.' },
  { categoryCode: 'A', name: 'Булат-Метал', region: null, location: 'Київ, вул. Харківське шосе 172-Б, оф. 204', phone: '+380983179775', email: 'bulatmetal@gmail.com', website: 'https://bulat-metal.com.ua/', whatTheyDo: 'Гуртовий і роздрібний постачальник кріплення (болти, гайки, шайби, анкери, заклепки, стопорні кільця, шпонки) зі сталі/нержавійки А2-А4.' },

  // B — Різка профільної/квадратної труби в розмір
  { categoryCode: 'B', name: 'Метал Холдінг (Хмельницький)', region: 'Хмельницька обл.', location: 'Хмельницький, вул. Романа Шухевича, 117', phone: '+380675394834', email: null, website: 'https://metal-holding.ua/khmelnytskyi/', whatTheyDo: 'Регіональний склад металопрокату з різкою в розмір — локальна альтернатива мережевому Метінвест-СМЦ, потенційно дешевша для невеликих партій.' },
  { categoryCode: 'B', name: 'АВ Метал Груп (Хмельницький)', region: 'Хмельницька обл.', location: 'Хмельницький, кілька майданчиків (Вінницьке шосе 6, вул. Чорновола 88, вул. Р. Шухевича 14)', phone: '+380672381996', email: 'office@avmg.com.ua', website: 'https://avmg.ua/', whatTheyDo: 'Мережа металобаз з порізкою профільної труби та прокату — кілька точок видачі в регіоні замовника.' },
  { categoryCode: 'B', name: 'Стіллар', region: 'Київська обл.', location: 'Київ, вул. Пшеничная, 2', phone: '+380442246069', email: 'post@ssc.org.ua', website: 'https://ssc.org.ua', whatTheyDo: 'Металобаза повного асортименту прокату з різкою на замовлення, публічний прайс-лист цін.' },
  { categoryCode: 'B', name: 'Steel Group', region: 'Київська обл.', location: 'Київ, вул. Металообробки, 24', phone: '+380983664539', email: 'info@steel.com.ua', website: 'https://steel.com.ua/rizannya-trub/', whatTheyDo: 'Лазерна порізка круглих і профільних труб, кутика, швелера в розмір — профільна спеціалізація саме під різку труб.' },

  // V — Лазерна різка + гнуття в одному цеху
  { categoryCode: 'V', name: 'ТОВ «Валон-А»', region: 'Хмельницька обл.', location: 'Хмельницький, вул. Гарнізонна, 9', phone: '+380979684335', email: 'valon-a_tov@ukr.net', website: 'https://www.valon-a.org', whatTheyDo: 'Невеликий регіональний цех у Хмельницькому — лазерна порізка та гнуття металу, ближче до виробництва замовника.' },
  { categoryCode: 'V', name: 'Olvit Engineering', region: 'Тернопільська обл.', location: 'Тернопіль, вул. Шкільна, 3', phone: '+380672002019', email: 'olvit1984@gmail.com', website: 'https://www.olvit-service.com', whatTheyDo: 'Лазерна різка листового металу за доступними цінами, гнуття металу, 3D-фрезерування, порошкове фарбування.' },
  { categoryCode: 'V', name: 'Forgeron', region: 'Чернівецька обл.', location: 'Чернівці, вул. Авангардна, 11', phone: '+380977873107', email: 'info.forgeron.ua@gmail.com', website: 'https://forgeroncv.business.site/', whatTheyDo: 'Невелика майстерня в Чернівцях — лазерна різка металу на замовлення під конкретне креслення.' },
  { categoryCode: 'V', name: 'Gildebrandt', region: 'Львівська обл.', location: 'смт Малехів, Львівська обл.', phone: '+380676707100', email: 'gildebrandt@gildebrandt.com', website: 'https://gildebrandt.com/', whatTheyDo: 'Повний цикл: лазерна різка сталі/нержавійки/алюмінію, гнуття листового металу та труб на ЧПУ, зварювання.' },

  // G_A — Привідна механіка — мотор-редуктори
  { categoryCode: 'G_A', name: 'НВО Гідромаш-1', region: 'Київська обл.', location: 'Київ, вул. Північно-Сирецька, 3', phone: '+380682452020', email: 'zakaz.gidromash@gmail.com', website: 'https://npo-gidromash.com.ua/', whatTheyDo: 'Український виробник (не перепродавець) черв\'ячних мотор-редукторів серії NMRV, включно з NMRV40 — пряме виробництво потенційно дешевше за імпортерів.' },

  // G_B — Привідна механіка — підшипники
  { categoryCode: 'G_B', name: 'Агропромпідшипник (Агропідшипник)', region: 'Тернопільська обл.', location: 'Тернопіль, вул. Тролейбусна, 17', phone: '+380674672200', email: null, website: null, whatTheyDo: 'Регіональний магазин підшипників вітчизняного та іноземного виробництва, філія в Тернополі.' },
  { categoryCode: 'G_B', name: 'ТОВ «Західпідшипник»', region: 'Хмельницька обл.', location: 'Хмельницький, вул. Тернопільська, 13', phone: '+380673801404', email: null, website: null, whatTheyDo: 'Торгівля деталями для автотранспорту та сільгосптехніки, ймовірно має в асортименті й стандартні кулькові підшипники — варто перевірити ціну окремо.' },

  // G_V — Привідна механіка — ролики та шестерні
  { categoryCode: 'G_V', name: 'Шестерні-сервіс', region: 'Київська обл.', location: 'смт. Коцюбинське, вул. Бакала, 44в', phone: '+380689040224', email: 'shesterni.kiev@gmail.com', website: 'https://shesterni.com.ua/', whatTheyDo: 'Виробниче підприємство: виготовлення шестерень, вал-шестерень, зубчастих коліс, зірочок, муфт — профільний виробник, не посередник.' },

  // G_G — Привідна механіка — Т-гайки
  { categoryCode: 'G_G', name: 'AluMarket', region: 'Київська обл.', location: 'с. Софіївська Борщагівка, вул. Промислова, 11', phone: '+380685901010', email: 'info@alumarket.com.ua', website: 'https://alumarket.com.ua/', whatTheyDo: 'Пряма торгівля алюмінієвим профілем і фурнітурою (Т-гайки для різних серій) — не лише брендований Bosch, тому потенційно дешевше.' },
  { categoryCode: 'G_G', name: 'CNC Lab Studio', region: 'Львівська обл.', location: 'Львівська обл.', phone: null, email: null, website: 'https://cncls.com.ua/ua/g16605364-alyuminievyj-profil-furnitura', whatTheyDo: 'Продаж алюмінієвого станочного профілю та фурнітури (включно з Bosch-сумісною) — регіональна альтернатива київським постачальникам.' },

  // D — Токарні/механооброблені деталі
  { categoryCode: 'D', name: 'Fill-сервіс', region: 'Чернівецька обл.', location: 'Чернівці, вул. Південно-Кільцева, 2в (гаражний кооператив 18)', phone: '+380961943425', email: null, website: null, whatTheyDo: 'Токарна обробка металу на замовлення — виготовлення валів, втулок та деталей за кресленням.' },
  { categoryCode: 'D', name: 'Д-мітал', region: 'Чернівецька обл.', location: 'Чернівці, вул. Маланчука Олександра (Миколаївська), 36п', phone: '+380665717378', email: null, website: null, whatTheyDo: 'Токарна і фрезерна обробка металу, виготовлення деталей та виробів на замовлення.' },

  // E — Зварні рамні конструкції
  { categoryCode: 'E', name: 'ФОП Черняєв', region: 'Хмельницька обл.', location: 'Хмельницький, вул. Гетьмана Мазепи (Маршала Красовського), 6/1', phone: '+380962122649', email: null, website: null, whatTheyDo: 'Виготовлення металевих каркасів та ангарів, прийом/переробка металопрокату.' },

  // J — Конвеєрні стрічки, щітки та ущільнювачі
  { categoryCode: 'J', name: 'ТОВ «Євро Белт»', region: 'Черкаська обл.', location: 'Черкаси, вул. Чигиринська, 66', phone: '+380991873003', email: '0676111533@ukr.net', website: 'https://eurobelt.in.ua', whatTheyDo: 'Офіційний представник бренду SAVA (Словенія) в Україні — конвеєрні/транспортерні стрічки ПВХ і ПУ, вулканізація.' },
  { categoryCode: 'J', name: 'KIAplast', region: 'Дніпропетровська обл.', location: 'Дніпро, вул. Зимових Походів (Молодогвардійська), 6, оф. 116', phone: '+380665373486', email: 'sales@kiaplast.com.ua', website: 'https://www.kiaplast.com.ua', whatTheyDo: 'Перший і єдиний в Україні виробник щіткових ущільнювачів (з 2017 р.) — прямий виробник, не перепродавець.' },
  { categoryCode: 'J', name: 'ТОВ «Кіоріно» (CHIORINO Ukraine)', region: 'Полтавська обл.', location: 'с. Щербані, Полтавський р-н, вул. Світла, 3Б', phone: '+380508065605', email: 'office@chiorino.com.ua', website: 'https://chiorino.com.ua', whatTheyDo: 'Виробник конвеєрних стрічок та пасів в Україні (не просто дистриб\'ютор) — пряме виробництво.' },
];

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();

  const companySlugArg = process.argv.find((a) => a.startsWith('--company-slug='));
  const companySlug = companySlugArg ? companySlugArg.split('=')[1] : '131313';
  const company = await prisma.company.findUnique({ where: { slug: companySlug } });
  if (!company) {
    console.error(`No company with slug "${companySlug}" found. Aborting.`);
    await prisma.$disconnect();
    process.exit(1);
  }
  console.log(`Target company: ${company.name} (slug "${companySlug}")`);

  const categories = await prisma.sourcingCategory.findMany({
    where: { companyId: company.id },
    select: { id: true, code: true, name: true },
  });
  const categoryIdByCode = new Map(categories.map((c) => [c.code, c.id]));

  console.log(`\nCandidates to seed: ${CANDIDATES.length}`);
  const byCode = new Map<string, number>();
  for (const c of CANDIDATES) byCode.set(c.categoryCode, (byCode.get(c.categoryCode) ?? 0) + 1);
  for (const [code, count] of byCode) {
    const found = categoryIdByCode.has(code) ? 'OK' : 'MISSING CATEGORY';
    console.log(`  ${code}: ${count} candidates (${found})`);
  }

  if (!apply) {
    console.log('\nDry run only — rerun with --apply to write.');
    await prisma.$disconnect();
    return;
  }

  let created = 0;
  let skipped = 0;
  for (const cand of CANDIDATES) {
    const categoryId = categoryIdByCode.get(cand.categoryCode);
    if (!categoryId) {
      console.warn(`  Skipping candidate "${cand.name}" — unknown category code ${cand.categoryCode}`);
      continue;
    }
    const existing = await prisma.sourcingCandidateSupplier.findFirst({
      where: { companyId: company.id, categoryId, name: cand.name },
    });
    if (existing) {
      skipped++;
      continue;
    }
    const row = await prisma.sourcingCandidateSupplier.create({
      data: {
        companyId: company.id,
        categoryId,
        name: cand.name,
        region: cand.region,
        location: cand.location,
        phone: cand.phone,
        email: cand.email,
        website: cand.website,
        whatTheyDo: cand.whatTheyDo,
        source: 'web_search',
      },
    });
    await prisma.sourcingOutreach.create({
      data: { companyId: company.id, candidateSupplierId: row.id, status: 'NOT_CONTACTED' },
    });
    created++;
  }
  console.log(`\nCreated ${created} new candidate suppliers (+ outreach rows); ${skipped} already existed (idempotent re-run).`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('SEED FAILED:', err);
  process.exit(1);
});
