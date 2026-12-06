import { InviteLinkMemory } from './invite-link-memory';
import { describeInviteLinkContract } from './invite-link-service.shared-spec';

describeInviteLinkContract('InviteLinkMemory', () => {
  const memory = new InviteLinkMemory();
  let now = new Date();
  memory.now = () => now;

  return {
    service: memory,
    seedOther: (zoneId) =>
      memory.addLink(zoneId, { createdByUsername: 'Marta' }),
    addPerson: (linkId, person) => memory.addPerson(linkId, person),
    setNow: (next) => {
      now = next;
    },
  };
});
