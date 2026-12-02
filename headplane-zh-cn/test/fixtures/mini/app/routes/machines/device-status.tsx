export function DeviceStatus({ machine }: { machine: Machine }) {
  const online = machine.online
  return (
    <div>
      <span>{online ? 'Online' : 'Offline'}</span>
      <span title="Last seen">最后在线</span>
      <span className="dot" />
      then
      {machine.version}
    </div>
  )
}
