import { Component, type ReactNode } from 'react';

/** Contains a failing system so the rest of the planner keeps working. */
export default class Safe extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.warn(`[${this.props.name}] disabled after an error`, error); }
  render() { return this.state.failed ? null : this.props.children; }
}
