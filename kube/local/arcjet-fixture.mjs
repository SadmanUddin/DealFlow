if (process.env.NODE_ENV !== 'development' || process.env.R2_ENDPOINT !== 'http://dealflow-fixture:8081') {
  throw new Error('The Arcjet fixture requires the disposable DealFlow namespace configuration');
}

const protector = {
  withRule: () => protector,
  protect: async () => ({ conclusion: 'ALLOW', isDenied: () => false }),
};

export default protector;
