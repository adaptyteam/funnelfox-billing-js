module.exports = {
  process(html) {
    return { code: 'module.exports = ' + JSON.stringify(html) };
  },
};
