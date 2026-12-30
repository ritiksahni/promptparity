// Synthetic ticket service. One timeout happens AFTER the write, one before.
// The destination must enforce uniqueness for retries to be safe.
export function processQueue(requests, fixed) {
  const tickets = [];
  function create(key, team, attempt) {
    if (key === 'esc-104' && !attempt) throw new Error('Connection refused');
    if (fixed && tickets.some(ticket => ticket.external_id === key)) return;
    tickets.push({ external_id: key, ticket_id: 'T-' + (401 + tickets.length), team });
    if (key === 'esc-102' && !attempt) throw new Error('Response lost');
  }

  for (const { job, queue } of requests) {
    const team = !fixed && job.id === 'esc-107' ? 'infra' : queue;
    try {
      create(job.id, team, 0);
    } catch (error) {
      if (fixed || error.message === 'Response lost') create(job.id, team, 1);
    }
  }
  return tickets;
}
