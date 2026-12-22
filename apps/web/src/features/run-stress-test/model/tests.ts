import { gradeFor, judgeStress, type StressReport, type StressTest } from '@repo/types';

/** The setup of a saved test, without what was measured. */
export function setupOf({ figures: _figures, fingerprint: _fingerprint, testedAt: _testedAt, author: _author, stale: _stale, ...test }: StressReport): StressTest {

    return test;
}

/** The test that ran last, of one part or of the whole design. */
export function newestTest(tests: StressReport[], partId?: string) {

    return tests
        .filter((test) => !partId || test.partId === partId)
        .reduce<StressReport | undefined>((best, test) => (!best || test.testedAt > best.testedAt ? test : best), undefined);
}

/** The one test that sums a part up: one that failed, or the newest. Tests of an older shape of the part say nothing about it. */
export function tellingTest(tests: StressReport[], partId: string) {

    const current = tests.filter((test) => test.partId === partId && !test.stale);

    const failed = current.filter((test) => !judgeStress(test, test.figures).passed);

    return newestTest(failed.length ? failed : current);
}

/** A saved test in place of its older self, or behind the others. */
export function withReport(tests: StressReport[], report: StressReport) {

    return tests.some(({ id }) => id === report.id) ? tests.map((test) => (test.id === report.id ? report : test)) : [...tests, report];
}

/** The wanted name, or the same with the first free number. */
export function freeName(wanted: string, taken: string[]) {

    let name = wanted;

    for (let number = 2; taken.includes(name); number++) name = wanted + ' ' + number;

    return name;
}

/** Whether two tests ask for the same: the same name and the same limits. */
export const sameRules = (a: StressTest, b: StressTest) => a.name === b.name && a.requiredSafety === b.requiredSafety && a.maxDeflectionMm === b.maxDeflectionMm;

/** Why a test cannot run yet, as a next step. */
export function missingFrom({ grade, holds, loads, gravity }: StressTest, material: string) {

    if (!grade && !gradeFor(material)) return 'Pick a material first';

    if (!holds.length) return 'Add a hold first';

    return loads.length || gravity ? undefined : 'Add a load first';
}
