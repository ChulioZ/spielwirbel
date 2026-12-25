'use strict';

/* The MCP tools (#1898), by name and by what they may do. A leaf module: the
   server registers from it, and both repo backends count usage over it, so a
   name nobody declared here can never become a stored key or a panel line. */

const READ_TOOLS = ['list_rounds', 'get_round', 'list_games', 'get_game', 'list_sessions', 'get_session', 'list_open_votes'];
const WRITE_TOOLS = ['add_game', 'update_game', 'start_vote', 'cast_vote', 'start_session', 'finish_session', 'log_past_session'];
const TOOLS = [...READ_TOOLS, ...WRITE_TOOLS];

module.exports = { READ_TOOLS, WRITE_TOOLS, TOOLS };
