import React, { useEffect, useRef, useState } from 'react'
import MDXComponents from '@theme-original/MDXComponents'

// A wide table scrolls sideways. It is a Tab stop while it does, so that the
// arrow keys can scroll it.
function Table(props) {
  const ref = useRef(null)
  const [scrolls, setScrolls] = useState(false)
  useEffect(() => {
    const table = ref.current
    const observer = new ResizeObserver(() => setScrolls(table.scrollWidth > table.clientWidth))
    observer.observe(table)
    return () => observer.disconnect()
  }, [])
  return <table ref={ref} tabIndex={scrolls ? 0 : undefined} {...props} />
}

// The only inputs in Markdown are the checkboxes of a task list.
const Input = (props) => <input aria-label={props.checked ? 'Done' : 'To do'} {...props} />

export default { ...MDXComponents, table: Table, input: Input }
