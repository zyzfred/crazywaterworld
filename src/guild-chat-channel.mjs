// Older game packages encode the guild channel as an enum; newer ones use ChatChannel.type.
export function guildChatChannel(protocol) {
  const type = protocol?.ChatChannelType?.CHAT_GUILD;
  if (Number.isInteger(type)) return { type };
  return protocol?.ChatChannel?.CHAT_GUILD;
}

export function chatChannelType(channel) {
  return typeof channel === 'number' ? channel : channel?.type;
}
