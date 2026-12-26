import { TeamSetupZod, type SavedTeam, type TeamAgent } from '@repo/types';

import { EVERYBODY } from './access.ts';

import type { Db } from 'mongodb';

// The agents each person put in their team. The page sends them with every run that has the team on.

interface TeamDocument {
    /** Who the team belongs to. */
    _id: string;
    agents: TeamAgent[];
    updatedAt: Date;
}

export const TEAMS_COLLECTION = 'app-teams';

interface Target {
    db: Db;
    /** Absent without sign-in, where everybody shares one team. */
    user: string | undefined;
}

const collection = (db: Db) => db.collection<TeamDocument>(TEAMS_COLLECTION);

/** A team that cannot be read, as after going back to an older version, counts as none. */
async function get({ db, user = EVERYBODY }: Target): Promise<SavedTeam> {

    const document = await collection(db).findOne({ _id: user });

    return { agents: TeamSetupZod.safeParse(document?.agents).data };
}

/** Replaces the whole team. Nobody in it means that the lead chooses. */
async function save({ db, user = EVERYBODY, agents }: Target & { agents: TeamAgent[] }): Promise<SavedTeam> {

    await collection(db).updateOne({ _id: user }, { $set: { agents, updatedAt: new Date() } }, { upsert: true });

    return { agents };
}

async function erase({ db, user }: { db: Db; user: string }) {

    await collection(db).deleteOne({ _id: user });
}

export const $$savedTeams = { get, save, erase };
