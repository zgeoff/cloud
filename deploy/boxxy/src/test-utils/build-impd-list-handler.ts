import { http, HttpResponse } from 'msw';

// impd's answer to the imp list of the mock environment's impd, with no imp, which the
// `noslop-imp` worker asks for as soon as the server has it. Each call hands on its authorization
// header. A hand-written handler, because the install takes an https impd address alone, and the
// test impd of @impz/testing serves http on loopback.
export function buildImpdListHandler(onList: (authorization: string | null) => void = () => {}) {
  return http.post('https://impd.example.test/rpc/imps/list', ({ request }) => {
    onList(request.headers.get('authorization'));

    return HttpResponse.json({ json: [] });
  });
}
