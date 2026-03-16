using Microsoft.AspNetCore.SignalR;
using System.Collections.Concurrent;

namespace Gather_alt.Hubs
{
    // Hub used for real-time signaling between Angular clients.
    // Clients join a session (group) by sessionId and exchange messages.
    public class SignalingHub : Hub
    {
        private sealed class ConnectionInfo 
        { 
            public string UserId { get; } 
            public HashSet<string> Sessions { get; } = new(); 
            public ConnectionInfo(string userId) => UserId = userId; 
        }

        // connectionId -> (userId, sessions)
        private static readonly ConcurrentDictionary<string, ConnectionInfo> Connections = new();
        // sessionId -> set(userId) (ConcurrentDictionary as a set)
        private static readonly ConcurrentDictionary<string, ConcurrentDictionary<string, byte>> SessionUsers = new();

        public override Task OnConnectedAsync() => base.OnConnectedAsync();

        // Create a session by id. Returns false if it already exists.
        public Task<bool> CreateSession(string sessionId)
            => Task.FromResult(SessionUsers.TryAdd(sessionId, new ConcurrentDictionary<string, byte>()));

        public Task<bool> SessionExists(string sessionId)
            => Task.FromResult(SessionUsers.ContainsKey(sessionId));

        public async Task JoinSession(string sessionId, string userId)
        {
            if (!SessionUsers.TryGetValue(sessionId, out var users))
                throw new HubException("SessionNotFound");

            await Groups.AddToGroupAsync(Context.ConnectionId, sessionId);

            var info = Connections.GetOrAdd(Context.ConnectionId, _ => new ConnectionInfo(userId));
            lock (info.Sessions) info.Sessions.Add(sessionId);

            users[userId] = 0;

            // Notify others and publish participants count to the whole group
            await Clients.OthersInGroup(sessionId).SendAsync(
                "SignalReceived", Context.ConnectionId,
                new { type = "user-joined", sessionId, userId });

            await Clients.Group(sessionId).SendAsync(
                "SignalReceived", Context.ConnectionId,
                new { type = "participants", sessionId, userCount = users.Count });
        }

        public async Task LeaveSession(string sessionId)
        {
            await Groups.RemoveFromGroupAsync(Context.ConnectionId, sessionId);

            if (Connections.TryGetValue(Context.ConnectionId, out var info))
            {
                string userId = info.UserId;
                lock (info.Sessions) info.Sessions.Remove(sessionId);

                if (SessionUsers.TryGetValue(sessionId, out var users))
                {
                    users.TryRemove(userId, out _);

                    await Clients.OthersInGroup(sessionId).SendAsync(
                        "SignalReceived", Context.ConnectionId,
                        new { type = "user-left", sessionId, userId });

                    await Clients.Group(sessionId).SendAsync(
                        "SignalReceived", Context.ConnectionId,
                        new { type = "participants", sessionId, userCount = users.Count });
                }
            }
        }

        // Only allow signaling from members of the session
        public Task SendSignal(string sessionId, object payload)
        {
            if (!SessionUsers.TryGetValue(sessionId, out var users))
                throw new HubException("SessionNotFound");

            if (!Connections.TryGetValue(Context.ConnectionId, out var info) || !users.ContainsKey(info.UserId))
                throw new HubException("NotInSession");

            return Clients.OthersInGroup(sessionId).SendAsync("SignalReceived", Context.ConnectionId, payload);
        }

        public override async Task OnDisconnectedAsync(Exception? exception)
        {
            if (Connections.TryRemove(Context.ConnectionId, out var info))
            {
                List<string> sessions;
                lock (info.Sessions) sessions = info.Sessions.ToList();

                foreach (var sessionId in sessions)
                {
                    if (SessionUsers.TryGetValue(sessionId, out var users))
                    {
                        users.TryRemove(info.UserId, out _);

                        await Clients.OthersInGroup(sessionId).SendAsync(
                            "SignalReceived", Context.ConnectionId,
                            new { type = "user-left", sessionId, userId = info.UserId });

                        await Clients.Group(sessionId).SendAsync(
                            "SignalReceived", Context.ConnectionId,
                            new { type = "participants", sessionId, userCount = users.Count });
                    }

                    await Groups.RemoveFromGroupAsync(Context.ConnectionId, sessionId);
                }
            }

            await base.OnDisconnectedAsync(exception);
        }
    }
}
