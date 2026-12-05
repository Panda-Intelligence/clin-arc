import type { D1DatabaseLike, D1PreparedStatementLike } from './d1-r2-storage.ts'

type Action =
  | 'INVITE_ISSUED'
  | 'INVITE_REISSUED'
  | 'INVITE_REDEEMED'
  | 'STUDY_ACCESS_CHANGED'
  | 'MEMBER_REVOKED'

interface SponsorAccessAudit {
  invitation(
    action: 'INVITE_ISSUED' | 'INVITE_REISSUED',
    actorId: string,
    inviteHash: string,
    studyId?: string | null
  ): D1PreparedStatementLike
  redemption(sessionHash: string): D1PreparedStatementLike
  changeGrant(
    orgId: string,
    actorId: string,
    memberId: string,
    studyId: string,
    newRole: string | null
  ): D1PreparedStatementLike
  revokeGrants(orgId: string, actorId: string, memberId: string): D1PreparedStatementLike
  revokeMember(orgId: string, actorId: string, memberId: string): D1PreparedStatementLike
}

export function sponsorAccessAudit(db: D1DatabaseLike, now: number): SponsorAccessAudit {
  // Each scope is a server-owned query that selects only affected members and studies.
  // The owning route executes this statement in the same D1 batch as its mutation.
  function append(
    action: Action,
    actorId: string | null,
    scope: string,
    ...bindings: unknown[]
  ): D1PreparedStatementLike {
    return db
      .prepare(
        `INSERT INTO sponsor_access_audit
      (org_id,sequence,event_type,actor_id,member_id,study_id,previous_role,new_role,occurred_at)
      SELECT target.org_id, COALESCE((SELECT MAX(a.sequence) FROM sponsor_access_audit a WHERE a.org_id=target.org_id),0)
        + ROW_NUMBER() OVER (PARTITION BY target.org_id ORDER BY target.member_id,target.study_id),
        ?,COALESCE(?,target.member_id),target.member_id,target.study_id,target.previous_role,target.new_role,?
      FROM (${scope}) target`
      )
      .bind(action, actorId, now, ...bindings)
  }
  return {
    invitation(action, actorId, inviteHash, studyId = null) {
      return append(
        action,
        actorId,
        `SELECT m.org_id,m.member_id,? AS study_id,NULL AS previous_role,COALESCE(g.role,m.org_role) AS new_role
         FROM sponsor_invites i JOIN sponsor_members m ON m.member_id=i.member_id
         LEFT JOIN sponsor_grants g ON g.org_id=m.org_id AND g.member_id=m.member_id AND g.study_id=?
         WHERE i.token_hash=?`,
        studyId,
        studyId,
        inviteHash
      )
    },
    redemption(sessionHash) {
      return append(
        'INVITE_REDEEMED',
        null,
        `SELECT m.org_id,m.member_id,NULL AS study_id,NULL AS previous_role,m.org_role AS new_role
         FROM sponsor_sessions s JOIN sponsor_members m ON m.member_id=s.member_id WHERE s.token_hash=?`,
        sessionHash
      )
    },
    changeGrant(orgId, actorId, memberId, studyId, newRole) {
      return append(
        'STUDY_ACCESS_CHANGED',
        actorId,
        `SELECT m.org_id,m.member_id,s.study_id,g.role AS previous_role,? AS new_role
         FROM sponsor_members m JOIN sponsor_studies s ON s.org_id=m.org_id
         LEFT JOIN sponsor_grants g ON g.org_id=m.org_id AND g.member_id=m.member_id AND g.study_id=s.study_id
         WHERE m.org_id=? AND m.member_id=? AND m.org_role='member' AND s.study_id=? AND g.role IS NOT ?`,
        newRole,
        orgId,
        memberId,
        studyId,
        newRole
      )
    },
    revokeGrants(orgId, actorId, memberId) {
      return append(
        'STUDY_ACCESS_CHANGED',
        actorId,
        `SELECT g.org_id,g.member_id,g.study_id,g.role AS previous_role,NULL AS new_role
         FROM sponsor_grants g JOIN sponsor_members m ON m.org_id=g.org_id AND m.member_id=g.member_id
         WHERE g.org_id=? AND g.member_id=? AND m.org_role='member'`,
        orgId,
        memberId
      )
    },
    revokeMember(orgId, actorId, memberId) {
      return append(
        'MEMBER_REVOKED',
        actorId,
        `SELECT org_id,member_id,NULL AS study_id,org_role AS previous_role,NULL AS new_role
         FROM sponsor_members WHERE org_id=? AND member_id=? AND org_role='member'`,
        orgId,
        memberId
      )
    }
  }
}
