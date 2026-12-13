export async function chooseDeskAgent(panel, value) {
  const open = await panel.getAttribute('data-expanded') !== null
  if (open) await panel.getByRole('button', { name: 'Collapse chat', exact: true }).click()
  await panel.getByRole('combobox', { name: 'Choose agent' }).selectOption(value)
  if (open && await panel.getAttribute('data-expanded') === null) await panel.locator('.desk-agent-gem').click()
}
